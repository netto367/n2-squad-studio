import Foundation
import Security
import CryptoKit
import AVFoundation
import AppKit

typealias Object = [String:Any]
struct Failure: LocalizedError { let message:String; var errorDescription:String?{message}; init(_ message:String){self.message=message} }
func emit(_ value:Object){if let data=try? JSONSerialization.data(withJSONObject:value,options:[.sortedKeys]),let line=String(data:data,encoding:.utf8){print(line);fflush(stdout)}}
func digest(_ value:String)->String {SHA256.hash(data:Data(value.utf8)).map{String(format:"%02x",$0)}.joined()}
func random()->String {var bytes=[UInt8](repeating:0,count:32);precondition(SecRandomCopyBytes(kSecRandomDefault,bytes.count,&bytes)==errSecSuccess);return Data(bytes).base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")}
func challenge(_ value:String)->String {Data(SHA256.hash(data:Data(value.utf8))).base64EncodedString().replacingOccurrences(of:"+",with:"-").replacingOccurrences(of:"/",with:"_").replacingOccurrences(of:"=",with:"")}
func write(_ object:Object,to url:URL)throws {try FileManager.default.createDirectory(at:url.deletingLastPathComponent(),withIntermediateDirectories:true,attributes:[.posixPermissions:0o700]);let data=try JSONSerialization.data(withJSONObject:object,options:[.sortedKeys]);try data.write(to:url,options:.atomic);try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:url.path)}
func read(_ url:URL)throws->Object {guard let v=try JSONSerialization.jsonObject(with:Data(contentsOf:url)) as? Object else{throw Failure("Estado local inválido; arquivo preservado.")};return v}
enum Keychain {
    static func query(_ account:String)->Object {[kSecClass as String:kSecClassGenericPassword,kSecAttrService as String:"app.n2squad.studio.cloud",kSecAttrAccount as String:account]}
    static func load(_ account:String)throws->Object? {var q=query(account);q[kSecReturnData as String]=true;var value:CFTypeRef?;let s=SecItemCopyMatching(q as CFDictionary,&value);if s==errSecItemNotFound{return nil};guard s==errSecSuccess,let d=value as? Data else{throw Failure("Não foi possível acessar a sessão no Keychain.")};return try JSONSerialization.jsonObject(with:d) as? Object}
    static func save(_ account:String,_ value:Object)throws {let data=try JSONSerialization.data(withJSONObject:value);let q=query(account);let s=SecItemUpdate(q as CFDictionary,[kSecValueData as String:data] as CFDictionary);if s==errSecItemNotFound{var insert=q;insert[kSecValueData as String]=data;insert[kSecAttrAccessible as String]=kSecAttrAccessibleWhenUnlockedThisDeviceOnly;guard SecItemAdd(insert as CFDictionary,nil)==errSecSuccess else{throw Failure("Não foi possível guardar a sessão no Keychain.")}}else if s != errSecSuccess{throw Failure("O Keychain recusou a atualização da sessão.")}}
    static func remove(_ account:String)throws {let s=SecItemDelete(query(account) as CFDictionary);guard s==errSecSuccess||s==errSecItemNotFound else{throw Failure("O Keychain não removeu a sessão.")}}
}
final class NoRedirect:NSObject,URLSessionTaskDelegate {func urlSession(_ session:URLSession,task:URLSessionTask,willPerformHTTPRedirection response:HTTPURLResponse,newRequest request:URLRequest,completionHandler:@escaping(URLRequest?)->Void){completionHandler(nil)}}
struct Reply {let data:Data;let status:Int;let headers:[AnyHashable:Any];func object()throws->Object {try JSONSerialization.jsonObject(with:data) as? Object ?? [:]};func header(_ key:String)->String? {headers.first{String(describing:$0.key).lowercased()==key.lowercased()}.map{String(describing:$0.value)}}}
protocol Transport {func request(_ url:URL,_ method:String,_ headers:[String:String],_ data:Data?)async throws->Reply}
final class NetworkTransport:Transport {
    let delegate=NoRedirect();lazy var session=URLSession(configuration:.ephemeral,delegate:delegate,delegateQueue:nil)
    func request(_ url:URL,_ method:String,_ headers:[String:String],_ data:Data?)async throws->Reply {
        var r=URLRequest(url:url);r.httpMethod=method;r.httpBody=data;r.timeoutInterval=60;for(k,v)in headers{r.setValue(v,forHTTPHeaderField:k)}
        let (d,response)=try await session.data(for:r);guard let h=response as? HTTPURLResponse else{throw Failure("Resposta de rede inválida.")};return Reply(data:d,status:h.statusCode,headers:h.allHeaderFields)
    }
}
func origin(_ value:String)throws->URL {guard let u=URL(string:value),u.scheme=="https",let host=u.host,u.user==nil,u.password==nil,u.query==nil,u.fragment==nil,["","/"].contains(u.path),!host.contains(":"),!host.hasPrefix("127."),!host.hasPrefix("10."),!host.hasPrefix("192.168."),!host.hasPrefix("169.254."),host != "localhost" else{throw Failure("Informe o endereço HTTPS do site oficial, sem caminhos ou credenciais.")};return u}
func sameOrigin(_ a:URL,_ b:URL)->Bool {a.scheme==b.scheme&&a.host==b.host&&a.port==b.port}
func resumableLocation(_ value:String,base:URL)throws->URL {guard let u=URL(string:value,relativeTo:base)?.absoluteURL,sameOrigin(u,base),u.user==nil,u.password==nil,u.path.hasPrefix("/storage/v1/upload/resumable/") else{throw Failure("O destino de upload foi recusado.")};return u}
func offset(_ value:String?,size:Int)throws->Int {guard let v=value,let n=Int(v),n>=0,n<=size else{throw Failure("O servidor retornou uma posição de upload inválida.")};return n}

struct Media {
    static func duration(_ url:URL)async throws->Double {let d=try await AVURLAsset(url:url).load(.duration).seconds;guard d.isFinite&&d>0 else{throw Failure("Vídeo inválido.")};return d}
    static func thumbnail(_ input:URL,_ output:URL,_ at:Double)async throws {
        let generator=AVAssetImageGenerator(asset:AVURLAsset(url:input));generator.appliesPreferredTrackTransform=true;generator.maximumSize=CGSize(width:1280,height:1280)
        let image=try await generator.image(at:CMTime(seconds:max(0,at),preferredTimescale:600)).image
        let bitmap=NSBitmapImageRep(cgImage:image);guard let data=bitmap.representation(using:output.pathExtension=="png" ? .png:.jpeg,properties:[.compressionFactor:0.85])else{throw Failure("Não foi possível gerar a capa.")};try data.write(to:output,options:.atomic)
    }
    static func export(_ input:URL,_ output:URL,start:Double?=nil,end:Double?=nil,remove:Bool=false)async throws {
        if FileManager.default.fileExists(atPath:output.path){throw Failure("O arquivo de destino já existe. O original foi preservado.")}
        let asset=AVURLAsset(url:input),duration=try await asset.load(.duration)
        var source:AVAsset=asset
        if let start=start,let end=end {
            guard start.isFinite&&end.isFinite&&start>=0&&end>start&&end<=duration.seconds else{throw Failure("Selecione um intervalo válido.")}
            let composition=AVMutableComposition();let ranges=remove ? [(0.0,start),(end,duration.seconds)].filter{$0.1-$0.0>0.02}:[(start,end)]
            guard !ranges.isEmpty else{throw Failure("O corte removeria o vídeo inteiro.")}
            let tracks=try await asset.load(.tracks)
            for track in tracks where track.mediaType == .video || track.mediaType == .audio {
                guard let target=composition.addMutableTrack(withMediaType:track.mediaType,preferredTrackID:kCMPersistentTrackID_Invalid)else{continue}
                target.preferredTransform=try await track.load(.preferredTransform);var cursor=CMTime.zero
                for(a,b)in ranges {let range=CMTimeRange(start:CMTime(seconds:a,preferredTimescale:600),duration:CMTime(seconds:b-a,preferredTimescale:600));try target.insertTimeRange(range,of:track,at:cursor);cursor=cursor+range.duration}
            };source=composition
        }
        // These AVAssetExportSession presets encode video as H.264 and audio as AAC.
        guard let session=AVAssetExportSession(asset:source,presetName:AVAssetExportPreset1920x1080)else{throw Failure("Este vídeo não pode ser convertido no Mac.")}
        session.outputURL=output;session.outputFileType = .mp4;session.shouldOptimizeForNetworkUse=true
        if let composition=source as? AVMutableComposition {
            let audios=composition.tracks(withMediaType:.audio);let mix=AVMutableAudioMix();mix.inputParameters=audios.map{let p=AVMutableAudioMixInputParameters(track:$0);p.setVolume(1,at:.zero);return p};session.audioMix=mix
        }else{
            let tracks=try await asset.loadTracks(withMediaType:.audio);let mix=AVMutableAudioMix();mix.inputParameters=tracks.map{let p=AVMutableAudioMixInputParameters(track:$0);p.setVolume(1,at:.zero);return p};session.audioMix=mix
        }
        await session.export();guard session.status == .completed else{try? FileManager.default.removeItem(at:output);throw Failure("Falha ao converter vídeo para MP4 H.264/AAC. O original foi preservado.")}
        let result=AVURLAsset(url:output),video=try await result.loadTracks(withMediaType:.video),audio=try await result.loadTracks(withMediaType:.audio)
        for track in video {let formats=try await track.load(.formatDescriptions);guard formats.allSatisfy({CMFormatDescriptionGetMediaSubType($0)==kCMVideoCodecType_H264})else{throw Failure("Codec de vídeo incompatível.")}}
        for track in audio {let formats=try await track.load(.formatDescriptions);guard formats.allSatisfy({CMFormatDescriptionGetMediaSubType($0)==kAudioFormatMPEG4AAC})else{throw Failure("Codec de áudio incompatível.")}}
        guard !video.isEmpty else{throw Failure("Arquivo sem vídeo.")}
    }
}

protocol Vault {func load(_ key:String)throws->Object?;func save(_ key:String,_ value:Object)throws;func remove(_ key:String)throws}
struct MacVault:Vault {func load(_ key:String)throws->Object?{try Keychain.load(key)};func save(_ key:String,_ value:Object)throws{try Keychain.save(key,value)};func remove(_ key:String)throws{try Keychain.remove(key)}}
final class MemoryVault:Vault {var values=[String:Object]();func load(_ key:String)throws->Object?{values[key]};func save(_ key:String,_ value:Object)throws{values[key]=value};func remove(_ key:String)throws{values.removeValue(forKey:key)}}
final class TestTransport:Transport {
    var bytes=0;var patches=0;var interrupt=true;var unauthorized=false
    func request(_ url:URL,_ method:String,_ headers:[String:String],_ data:Data?)async throws->Reply {
        if method=="POST"{return Reply(data:Data(),status:201,headers:["Location":"https://fixture.supabase.co/storage/v1/upload/resumable/test"])}
        if method=="HEAD"{return Reply(data:Data(),status:unauthorized ? 401:200,headers:["Upload-Offset":String(bytes)])}
        patches+=1
        guard Int(headers["Upload-Offset"] ?? "")==bytes else{throw Failure("Offset de teste errado.")}
        if interrupt&&patches==2{interrupt=false;throw Failure("Interrupção de teste.")}
        bytes+=(data?.count ?? 0);return Reply(data:Data(),status:204,headers:["Upload-Offset":String(bytes)])
    }
}
final class SetupTransport:Transport {
    let healthOrigin:String,user:String,authURL:String
    init(_ healthOrigin:String,user:String="fixture-owner",authURL:String="https://fixture.supabase.co"){self.healthOrigin=healthOrigin;self.user=user;self.authURL=authURL}
    func request(_ url:URL,_ method:String,_ headers:[String:String],_ data:Data?)async throws->Reply {
        let value:Object
        if url.host=="broker.example"&&url.path=="/api/setup/poll"{value=["origin":"https://own.example","supabase_url":"https://fixture.supabase.co","access_token":"fixture-access","refresh_token":"fixture-refresh","expires_in":3600,"user":["id":"fixture-owner"]]}
        else if url.host=="own.example"&&url.path=="/api/health"{value=["product":"n2-studio","version":1,"storage":"private","origin":healthOrigin,"auth_url":authURL,"publishable_key":"fixture-key"]}
        else if url.host=="fixture.supabase.co"&&url.path=="/auth/v1/user"{value=["id":user]}
        else{throw Failure("Rota não esperada no teste de setup.")}
        return Reply(data:try JSONSerialization.data(withJSONObject:value),status:200,headers:[:])
    }
}
func setupTransportTests()async throws {
    let root=FileManager.default.temporaryDirectory.appendingPathComponent("n2-setup-test-"+UUID().uuidString);try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true);defer{try? FileManager.default.removeItem(at:root)}
    let broker="https://broker.example",own="https://own.example",setupKey="setup:"+digest(broker)
    let vault=MemoryVault(),network=SetupTransport("https://other.example"),cloud=try Cloud(["origin":broker,"root":root.path],network:network,vault:vault)
    try vault.save(setupKey,["request":String(repeating:"a",count:43),"verifier":String(repeating:"b",count:43)])
    do{_ = try await cloud.finishSetup();throw Failure("Health com outra origem foi aceito.")}catch{guard error.localizedDescription.contains("backend N²")else{throw error}}
    guard vault.values["session:"+digest(own)]==nil&&vault.values["session:"+digest(broker)]==nil else{throw Failure("Sessão foi persistida antes da validação do backend.")}
    let authVault=MemoryVault(),authMismatch=try Cloud(["origin":broker,"root":root.path],network:SetupTransport(own,authURL:"https://another.supabase.co"),vault:authVault)
    try authVault.save(setupKey,["request":String(repeating:"a",count:43),"verifier":String(repeating:"b",count:43)])
    do{_ = try await authMismatch.finishSetup();throw Failure("URL Supabase divergente foi aceita.")}catch{guard error.localizedDescription.contains("URL Supabase")else{throw error}}
    guard authVault.values["session:"+digest(own)]==nil else{throw Failure("Sessão foi persistida para outro projeto Supabase.")}
    let mismatchVault=MemoryVault(),mismatch=try Cloud(["origin":broker,"root":root.path],network:SetupTransport(own,user:"different-owner"),vault:mismatchVault)
    try mismatchVault.save(setupKey,["request":String(repeating:"a",count:43),"verifier":String(repeating:"b",count:43)])
    do{_ = try await mismatch.finishSetup();throw Failure("Sessão de outro usuário foi aceita.")}catch{guard error.localizedDescription.contains("usuário")else{throw error}}
    guard mismatchVault.values["session:"+digest(own)]==nil else{throw Failure("Sessão de usuário divergente foi persistida.")}
    let validVault=MemoryVault(),valid=try Cloud(["origin":broker,"root":root.path],network:SetupTransport(own),vault:validVault)
    try validVault.save(setupKey,["request":String(repeating:"a",count:43),"verifier":String(repeating:"b",count:43)])
    _=try await valid.finishSetup()
    guard validVault.values["session:"+digest(own)]?["user"] as? Object != nil,validVault.values["session:"+digest(broker)]==nil else{throw Failure("Sessão não foi isolada na origem própria.")}
}
func transportTests()async throws {
    let root=FileManager.default.temporaryDirectory.appendingPathComponent("n2-tus-test-"+UUID().uuidString);try FileManager.default.createDirectory(at:root,withIntermediateDirectories:true);defer{try? FileManager.default.removeItem(at:root)}
    let file=root.appendingPathComponent("fictitious.bin"),size=7*1024*1024;try Data(repeating:42,count:size).write(to:file)
    let network=TestTransport(),vault=MemoryVault(),cloud=try Cloud(["origin":"https://fixture.example","root":root.path],network:network,vault:vault)
    try vault.save(cloud.key,["access_token":"fictitious","expires_at":Date().timeIntervalSince1970+3600,"user":["id":"fixture-owner"]])
    cloud.health=["auth_url":"https://fixture.supabase.co"]
    do{try await cloud.tus(file,object:"fixture-owner/test/video.mp4",mime:"video/mp4",jobKey:"test",cancel:root.appendingPathComponent("cancel"),progress:false);throw Failure("Interrupção não detectada.")}catch{guard network.bytes==6*1024*1024 else{throw Failure("Chunk inicial não confirmado.")}}
    // Recreate the client, as after an application restart; only server HEAD controls offset.
    let resumed=try Cloud(["origin":"https://fixture.example","root":root.path],network:network,vault:vault);resumed.health=cloud.health
    try await resumed.tus(file,object:"fixture-owner/test/video.mp4",mime:"video/mp4",jobKey:"test",cancel:root.appendingPathComponent("cancel"),progress:false)
    guard network.bytes==size&&network.patches==3 else{throw Failure("Retomada duplicou bytes.")}
    network.unauthorized=true
    do{try await resumed.tus(file,object:"fixture-owner/test/video.mp4",mime:"video/mp4",jobKey:"test",cancel:root.appendingPathComponent("cancel"),progress:false);throw Failure("Falha 401 não detectada.")}catch{guard error.localizedDescription.contains("Sessão recusada")else{throw error}}
    guard challenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")=="E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"else{throw Failure("Vetor PKCE inválido.")}
    try await setupTransportTests()
    emit(["state":"local_tested","tests":11,"detail":"Transporte simulado: retomada, PKCE, origem, projeto Supabase e usuário do setup aprovados. Nenhuma conexão remota realizada."])
}
final class Cloud {
    let base:URL,root:URL,key:String;let network:Transport;let vault:Vault;var session:Object=[:];var health:Object=[:]
    init(_ data:Object,network:Transport=NetworkTransport(),vault:Vault=MacVault())throws {base=try origin(data["broker"] as? String ?? data["origin"] as? String ?? "");root=URL(fileURLWithPath:data["root"] as? String ?? "");key="session:"+digest(base.absoluteString);self.network=network;self.vault=vault}
    func request(_ path:String,_ method:String="GET",_ body:Object?=nil,authenticated:Bool=true)async throws->Object {
        if authenticated&&session.isEmpty{try await authorize()}
        var h=["Content-Type":"application/json"];if authenticated{h["Authorization"]="Bearer \(session["access_token"] as? String ?? "")"}
        let r=try await network.request(base.appendingPathComponent(path),method,h,try body.map{try JSONSerialization.data(withJSONObject:$0)})
        guard (200...299).contains(r.status)else{if r.status==401||r.status==403{throw Failure("Autorização recusada. Entre novamente no site oficial.")};throw Failure((try? r.object()["error"] as? String) ?? "Falha de conexão (\(r.status)). Tente novamente.")};return try r.object()
    }
    func check()async throws {health=try await request("api/health",authenticated:false);guard health["product"] as? String=="n2-studio",health["version"] as? Int==1,health["storage"] as? String=="private",let returned=health["origin"] as? String,let u=try? origin(returned),sameOrigin(u,base)else{throw Failure("Este endereço não confirmou o backend N² e o armazenamento privado.")}}
    func authorize()async throws {
        guard let saved=try vault.load(key)else{throw Failure("Entre no site oficial para autorizar esta instalação.")};session=saved
        if (session["expires_at"] as? Double ?? 0)>Date().timeIntervalSince1970+90{return}
        if health.isEmpty{try await check()}
        guard let auth=health["auth_url"] as? String,let u=try? origin(auth),u.host?.hasSuffix(".supabase.co")==true,let publishable=health["publishable_key"] as? String,let refresh=session["refresh_token"] as? String else{throw Failure("Sessão incompleta. Entre novamente.")}
        let r=try await network.request(u.appendingPathComponent("auth/v1/token").appending(queryItems:[URLQueryItem(name:"grant_type",value:"refresh_token")]),"POST",["apikey":publishable,"Content-Type":"application/json"],try JSONSerialization.data(withJSONObject:["refresh_token":refresh]))
        guard r.status==200 else{throw Failure("Sessão expirada. Entre novamente no site oficial.")};session=try r.object();session["expires_at"]=Date().timeIntervalSince1970+(session["expires_in"] as? Double ?? 3600);try vault.save(key,session)
    }
    func beginSetup()async throws->Object {
        let verifier=random(),value=try await request("api/setup/start","POST",["challenge":challenge(verifier)],authenticated:false)
        guard let request=value["request"] as? String,request.range(of:"^[A-Za-z0-9_-]{43}$",options:.regularExpression) != nil,let raw=value["setup_url"] as? String,let url=URL(string:raw),sameOrigin(url,base),url.path=="/setup",let fragment=URLComponents(string:"https://setup.invalid/?"+(URLComponents(url:url,resolvingAgainstBaseURL:false)?.fragment ?? "")),fragment.queryItems?.first(where:{$0.name=="request"})?.value==request else{throw Failure("Endereço de configuração inválido.")}
        try vault.save("setup:"+digest(base.absoluteString),["verifier":verifier,"request":request])
        return ["state":"login_pending","open_url":raw,"detail":"Autorize suas contas e confirme a hospedagem no navegador."]
    }
    func finishSetup()async throws->Object {
        let account="setup:"+digest(base.absoluteString)
        guard let pair=try vault.load(account),let verifier=pair["verifier"] as? String,let request=pair["request"] as? String else{throw Failure("Inicie a configuração primeiro.")}
        let value=try await self.request("api/setup/poll","POST",["request":request,"verifier":verifier],authenticated:false)
        if value["pending"] as? Bool==true{return ["state":"login_pending","detail":"A autorização e a configuração ainda estão em andamento."]}
        guard let raw=value["origin"] as? String,let target=try? origin(raw),let access=value["access_token"] as? String,!access.isEmpty,let refresh=value["refresh_token"] as? String,!refresh.isEmpty,let user=value["user"] as? Object,let userID=user["id"] as? String,!userID.isEmpty,let expires=value["expires_in"] as? Double,expires>0 else{throw Failure("A configuração não retornou uma sessão válida.")}
        let owned=try Cloud(["origin":target.absoluteString,"root":root.path],network:network,vault:vault)
        try await owned.check()
        guard let expectedAuth=value["supabase_url"] as? String,let expectedOrigin=try? origin(expectedAuth),expectedOrigin.host?.hasSuffix(".supabase.co")==true,let auth=owned.health["auth_url"] as? String,let authOrigin=try? origin(auth),sameOrigin(expectedOrigin,authOrigin),let publishable=owned.health["publishable_key"] as? String else{throw Failure("A URL Supabase do backend próprio não corresponde ao projeto configurado.")}
        let identity=try await network.request(authOrigin.appendingPathComponent("auth/v1/user"),"GET",["Authorization":"Bearer \(access)","apikey":publishable],nil)
        guard identity.status==200,(try identity.object())["id"] as? String==userID else{throw Failure("A sessão retornada não pertence ao usuário autorizado.")}
        let session:Object=["access_token":access,"refresh_token":refresh,"expires_in":expires,"expires_at":Date().timeIntervalSince1970+expires,"user":["id":userID]]
        try vault.save(owned.key,session);try vault.remove(account)
        return ["state":"authorized","origin":target.absoluteString,"detail":"Backend próprio confirmado. Verificando a conexão e sincronizando metadados."]
    }
    var owner:String { (session["user"] as? Object)?["id"] as? String ?? "" }
    func tus(_ source:URL,object:String,mime:String,jobKey:String,cancel:URL,progress:Bool=true)async throws {
        let attrs=try FileManager.default.attributesOfItem(atPath:source.path),size=(attrs[.size] as? NSNumber)?.intValue ?? 0
        guard let auth=health["auth_url"] as? String,let storage=try? origin(auth),storage.host?.hasSuffix(".supabase.co")==true else{throw Failure("Supabase não configurado.")}
        let endpoint=storage.appendingPathComponent("storage/v1/upload/resumable");let account="tus:"+key+":"+jobKey
        try await authorize()
        func authHeaders()->[String:String]{["Authorization":"Bearer \(session["access_token"] as? String ?? "")","Tus-Resumable":"1.0.0","x-upsert":"false"]}
        var location:URL?;var sent=0
        if let saved=try vault.load(account),let value=saved["location"] as? String {
            location=try resumableLocation(value,base:storage)
            let head=try await network.request(location!,"HEAD",authHeaders(),nil)
            if head.status==404||head.status==410{throw Failure("O upload remoto expirou. Cancele este envio e inicie outro; o original permanece no Mac.")}
            guard head.status==200||head.status==204 else{throw Failure(head.status==401 ? "Sessão recusada. Entre novamente para retomar.":"Não foi possível consultar a posição do envio.")};sent=try offset(head.header("Upload-Offset"),size:size)
        }
        if location==nil {
            var h=authHeaders();h["Upload-Length"]=String(size)
            h["Upload-Metadata"]=["bucketName":"n2-studio-v1","objectName":object,"contentType":mime,"cacheControl":"60"].sorted{$0.key<$1.key}.map{$0.key+" "+Data($0.value.utf8).base64EncodedString()}.joined(separator:",")
            let created=try await network.request(endpoint,"POST",h,Data());guard created.status==201,let value=created.header("Location")else{throw Failure("Não foi possível iniciar o envio privado. Tente novamente.")};location=try resumableLocation(value,base:storage);try vault.save(account,["location":location!.absoluteString])
        }
        let file=try FileHandle(forReadingFrom:source);defer{try? file.close()}
        if progress{emit(["state":"uploading","sent":sent,"total":size])}
        while sent<size {
            if FileManager.default.fileExists(atPath:cancel.path){throw Failure("Envio pausado. O original e a posição remota foram preservados.")}
            try await authorize();try file.seek(toOffset:UInt64(sent));let chunk=try file.read(upToCount:min(6*1024*1024,size-sent)) ?? Data();guard !chunk.isEmpty else{throw Failure("O arquivo local mudou. O envio foi interrompido.")}
            var h=authHeaders();h["Upload-Offset"]=String(sent);h["Content-Type"]="application/offset+octet-stream"
            let r=try await network.request(location!,"PATCH",h,chunk)
            guard r.status==204 else{throw Failure(r.status==401||r.status==403 ? "Autorização recusada. Entre novamente para retomar.":"Envio interrompido. Retomar consultará os bytes confirmados no Supabase.")}
            let next=try offset(r.header("Upload-Offset"),size:size);guard next==sent+chunk.count else{throw Failure("Confirmação de upload inconsistente.")};sent=next
            if progress{emit(["state":"uploading","sent":sent,"total":size])}
        }
        // Keep the upload URL until the whole job is confirmed; restart HEAD is idempotent.
    }
    func run(_ data:Object)async throws {
        let action=data["action"] as? String ?? "test"
        if action=="disconnect"{try vault.remove(key);try vault.remove("pair:"+key);emit(["state":"disconnected","detail":"Sessão removida deste Mac. Dados, vídeos e links remotos conservados. Revogue também a integração no site do provedor se desejar."]);return}
        if action=="setup_start"{emit(try await beginSetup());return}
        if action=="setup_finish"{emit(try await finishSetup());return}
        try await check()
        if action=="login_start"{
            let verifier=random();let v=try await request("api/device/start","POST",["challenge":challenge(verifier)],authenticated:false)
            guard let login=v["login_url"] as? String,let u=URL(string:login),sameOrigin(u,base),let request=v["request"] as? String else{throw Failure("Pedido de login inválido.")}
            try vault.save("pair:"+key,["verifier":verifier,"request":request]);emit(["state":"login_pending","open_url":login,"detail":"Conclua login, verificações e autorização no site oficial. Depois volte e clique em Concluir login."]);return
        }
        if action=="login_finish"{
            guard let pair=try vault.load("pair:"+key)else{throw Failure("Inicie o login primeiro.")}
            let v=try await request("api/device/poll","POST",pair,authenticated:false)
            if v["pending"] as? Bool==true{emit(["state":"login_pending","detail":"A autorização no site ainda está pendente."]);return}
            guard v["access_token"] is String,v["refresh_token"] is String else{throw Failure("Sessão de produto inválida.")};var saved=v;saved["expires_at"]=Date().timeIntervalSince1970+(v["expires_in"] as? Double ?? 3600);try vault.save(key,saved);try vault.remove("pair:"+key);emit(["state":"authorized","detail":"Login do produto autorizado. Teste a conexão antes de compartilhar."]);return
        }
        try await authorize()
        if action=="test"{let v=try await request("api/connection/test","POST",[:]);guard v["authenticated"] as? Bool==true,v["metadata"] as? Bool==true,v["private_bucket"] as? Bool==true else{throw Failure("Teste remoto incompleto.")};emit(["state":"verified","owner":owner,"detail":"Login, leitura/escrita de metadados fictícios e bucket privado verificados. Upload e reprodução em outro aparelho ainda precisam de teste."]);return}
        if action=="sync"{
            let catalog=data["catalog"] as? Object ?? [:];_ = try await request("api/catalog","POST",["id":data["installation"] as? String ?? "mac","data":catalog]);emit(["state":"synced","detail":"Catálogo e configurações sincronizados. Arquivos pessoais não foram enviados."]);return
        }
        if action=="recover"{let catalog=try await request("api/catalog");try write(catalog,to:root.appendingPathComponent("recovered-"+digest(base.absoluteString+owner)+".json"));emit(["state":"recovered","catalog":catalog,"detail":"Catálogo recuperado para revisão. A biblioteca local foi preservada."]);return}
        if action=="download" {
            guard let id=data["id"] as? String,UUID(uuidString:id) != nil else{throw Failure("Vídeo inválido.")}
            let value=try await request("api/recordings/\(id)/download")
            guard let raw=value["url"] as? String,let url=URL(string:raw),let auth=health["auth_url"] as? String,let allowed=try? origin(auth),sameOrigin(url,allowed),url.path.hasPrefix("/storage/v1/object/sign/") else{throw Failure("Origem de download recusada.")}
            let directory=root.appendingPathComponent("downloads");try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
            let dest=directory.appendingPathComponent(id+".mp4"),temporary=directory.appendingPathComponent(id+".part")
            if !FileManager.default.fileExists(atPath:dest.path){
                let reply=try await network.request(url,"GET",[:],nil);guard reply.status==200,let r=value["recording"] as? Object,reply.data.count==(r["bytes"] as? Int)else{throw Failure("Download incompleto. Tente novamente.")};try reply.data.write(to:temporary,options:.atomic);try FileManager.default.setAttributes([.posixPermissions:0o600],ofItemAtPath:temporary.path);try FileManager.default.moveItem(at:temporary,to:dest)
            }
            emit(["state":"downloaded","recording":value["recording"] ?? [:],"file":dest.path,"detail":"Vídeo selecionado recuperado. Nenhum outro vídeo foi transferido."]);return
        }
        if action=="revoke"{_ = try await request("api/shares/revoke","POST",["hash":data["hash"] as? String ?? ""]);emit(["state":"revoked","detail":"Link revogado. Tokens de mídia emitidos antes da revogação duram até 60 segundos; bytes já baixados permanecem no aparelho."]);return}
        if action=="cancel_upload" {
            guard let recording=data["recording"] as? String else{throw Failure("Selecione a gravação do envio.")}
            let directory=root.appendingPathComponent(digest(base.absoluteString+owner+recording)),jobURL=directory.appendingPathComponent("job.json")
            let job=try read(jobURL);guard let id=job["id"] as? String,job["state"] as? String != "ready" else{throw Failure("Este envio já tem um link pronto; use Revogar link.")}
            _ = try await request("api/uploads/\(id)/cancel","POST",[:])
            try vault.remove("tus:"+key+":"+id);try vault.remove("tus:"+key+":"+id+":cover")
            try FileManager.default.moveItem(at:jobURL,to:directory.appendingPathComponent("cancelled-"+id+".json"))
            for name in ["video.mp4","cover.jpg","encoding.mp4"]{try? FileManager.default.removeItem(at:directory.appendingPathComponent(name))}
            emit(["state":"cancelled","detail":"Envio cancelado. O arquivo original continua na biblioteca; bytes parciais no provedor conservados para revisão de limpeza."]);return
        }
        guard action=="upload"else{throw Failure("Ação desconhecida.")}
        let password=data["password"] as? String ?? "";guard password.isEmpty||(8...128).contains(password.count)else{throw Failure("Use de 8 a 128 caracteres na senha.")}
        guard let local=data["file"] as? String,FileManager.default.fileExists(atPath:local),let recording=data["recording"] as? String else{throw Failure("Selecione uma gravação local.")}
        let identity=digest(base.absoluteString+owner+recording),directory=root.appendingPathComponent(identity)
        try FileManager.default.createDirectory(at:directory,withIntermediateDirectories:true,attributes:[.posixPermissions:0o700])
        let cancel=root.appendingPathComponent("cancel");try? FileManager.default.removeItem(at:cancel)
        let jobURL=directory.appendingPathComponent("job.json"),output=directory.appendingPathComponent("video.mp4"),cover=directory.appendingPathComponent("cover.jpg")
        var job:Object
        let sourceAttributes=try FileManager.default.attributesOfItem(atPath:local)
        let fingerprint=String((sourceAttributes[.size] as? NSNumber)?.int64Value ?? 0)+":"+String((sourceAttributes[.modificationDate] as? Date)?.timeIntervalSince1970 ?? 0)
        let sourceHash=try localFileHash(URL(fileURLWithPath:local))
        if FileManager.default.fileExists(atPath:jobURL.path){job=try read(jobURL);if let prior=job["source_hash"] as? String,prior != sourceHash{throw Failure("O conteúdo do vídeo mudou. Inicie um novo compartilhamento.")};guard job["source"] as? String==local,job["fingerprint"] as? String==fingerprint else{throw Failure("O arquivo desta gravação mudou. Inicie um novo compartilhamento.")}}
        else{job=["id":UUID().uuidString.lowercased(),"source":local,"fingerprint":fingerprint,"protected":!(data["password"] as? String ?? "").isEmpty,"state":"preparing"];try write(job,to:jobURL)}
        job["source_hash"]=sourceHash;try write(job,to:jobURL)
        emit(["state":"transcribing","detail":"Gerando legendas em português neste Mac…"])
        let captions=try localCaptions(local,directory.appendingPathComponent("captions.json"))
        if job["state"] as? String=="ready",let url=job["url"] as? String{
            let status=try await request("api/shares/status","POST",["hash":job["hash"] as? String ?? ""])
            if status["state"] as? String=="ready"{_ = try await request("api/recordings/\(job["id"] as! String)/captions","POST",captions);emit(["state":"ready","url":url,"hash":job["hash"] as? String ?? "","detail":"Link HTTPS recuperado e validade confirmada."]);return}
            job["state"]="uploaded";job.removeValue(forKey:"share_key");job.removeValue(forKey:"url");job.removeValue(forKey:"hash");try write(job,to:jobURL)
        }
        if job["protected"] as? Bool==true&&(data["password"] as? String ?? "").isEmpty{throw Failure("Informe novamente a senha escolhida para retomar este envio protegido.")}
        if !FileManager.default.fileExists(atPath:output.path){emit(["state":"processing","detail":"Convertendo cópia para MP4 H.264/AAC no Mac…"]);let temp=directory.appendingPathComponent("encoding.mp4");try? FileManager.default.removeItem(at:temp);try await Media.export(URL(fileURLWithPath:local),temp);try FileManager.default.moveItem(at:temp,to:output)}
        if !FileManager.default.fileExists(atPath:cover.path){try await Media.thumbnail(output,cover,0)}
        let attrs=try FileManager.default.attributesOfItem(atPath:output.path),size=(attrs[.size] as? NSNumber)?.intValue ?? 0
        let limit=(health["limits"] as? Object)?["file_bytes"] as? Int ?? 52428800
        guard size<=limit else{throw Failure("Arquivo convertido: \(size/1000000) MB. Limite configurado: \(limit/1000000) MB. Reduza duração/qualidade ou revise o plano no site oficial.")}
        var metadata=data;metadata["id"]=job["id"];metadata["bytes"]=size;metadata["duration"]=try await Media.duration(output);metadata.removeValue(forKey:"file");metadata.removeValue(forKey:"root");metadata.removeValue(forKey:"password")
        let remote=try await request("api/uploads","POST",metadata);guard let path=remote["object_path"] as? String,let coverPath=remote["cover_path"] as? String,path.hasPrefix(owner+"/"),coverPath.hasPrefix(owner+"/")else{throw Failure("Destino fora da sua conta.")}
        let jid=job["id"] as! String
        if remote["state"] as? String != "ready" {
            try await tus(output,object:path,mime:"video/mp4",jobKey:jid,cancel:cancel)
            try await tus(cover,object:coverPath,mime:"image/jpeg",jobKey:jid+":cover",cancel:cancel,progress:false)
        }
        emit(["state":"confirming","detail":"Confirmando arquivo e capa no armazenamento privado…"])
        let confirmed=try await request("api/uploads/\(jid)/confirm","POST",[:]);guard confirmed["ready"] as? Bool==true else{throw Failure("O armazenamento ainda não confirmou os arquivos. Tente retomar.")}
        _ = try await request("api/recordings/\(jid)/captions","POST",captions)
        if job["share_key"] == nil {job["share_key"]=random();try write(job,to:jobURL)}
        let shared=try await request("api/uploads/\(jid)/share","POST",["password":data["password"] as? String ?? "","days":data["days"] as? Int ?? 7,"idempotency":job["share_key"] as? String ?? ""]);guard let link=shared["url"] as? String,let u=URL(string:link),sameOrigin(u,base),u.scheme=="https"else{throw Failure("Link inválido; nenhum link foi copiado.")}
        job["state"]="ready";job["url"]=link;job["hash"]=shared["hash"];try write(job,to:jobURL)
        try vault.remove("tus:"+key+":"+jid);try vault.remove("tus:"+key+":"+jid+":cover")
        emit(["state":"ready","url":link,"hash":shared["hash"] as? String ?? "","detail":"Vídeo e legendas confirmados. Link pronto para copiar. O original continua no Mac."])
    }
}
func localFileHash(_ file:URL)throws->String {
    let handle=try FileHandle(forReadingFrom:file);defer{try? handle.close()};var value=SHA256()
    while let chunk=try handle.read(upToCount:1024*1024),!chunk.isEmpty{value.update(data:chunk)}
    return value.finalize().map{String(format:"%02x",$0)}.joined()
}
func localCaptions(_ source:String,_ output:URL)throws->Object {
    let bundled=URL(fileURLWithPath:CommandLine.arguments[0]).deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("Resources/transcribe.py")
    let script=FileManager.default.fileExists(atPath:bundled.path) ? bundled : URL(fileURLWithPath:FileManager.default.currentDirectoryPath).appendingPathComponent("tools/transcribe.py")
    guard FileManager.default.fileExists(atPath:script.path)else{throw Failure("Transcritor local ausente. Atualize o aplicativo.")}
    let task=Process();task.executableURL=URL(fileURLWithPath:"/usr/bin/python3");task.arguments=[script.path,"--input",source,"--output",output.path];task.standardOutput=FileHandle.nullDevice;task.standardError=FileHandle.nullDevice
    try task.run();task.waitUntilExit()
    guard task.terminationStatus==0 else{throw Failure("Não foi possível transcrever no Mac. Instale whisper-cpp e ffmpeg e execute tools/setup-transcription.py conforme docs/LEGENDAS.md. O original e o envio foram preservados para tentar novamente.")}
    let value=try read(output);guard value["language"] as? String=="pt",value["cues"] is [Object]else{throw Failure("Legendas locais inválidas.")}
    return ["language":"pt","cues":value["cues"] ?? []]
}

@main struct Bridge {
    static func main()async {
        do{
            let input=FileHandle.standardInput.readDataToEndOfFile();guard let data=try JSONSerialization.jsonObject(with:input) as? Object else{throw Failure("Pedido inválido.")}
            switch data["action"] as? String {
            case "probe":emit(["duration":try await Media.duration(URL(fileURLWithPath:data["file"] as! String))])
            case "thumbnail":try await Media.thumbnail(URL(fileURLWithPath:data["file"] as! String),URL(fileURLWithPath:data["output"] as! String),data["at"] as? Double ?? 0);emit(["ok":true])
            case "export":try await Media.export(URL(fileURLWithPath:data["file"] as! String),URL(fileURLWithPath:data["output"] as! String),start:data["start"] as? Double,end:data["end"] as? Double,remove:data["remove"] as? Bool ?? false);emit(["ok":true])
            case "transport_test":try await transportTests()
            case "local_test":
                let v=random();guard v.count==43&&challenge(v).count==43,(try? origin("http://example.com"))==nil,(try? origin("https://example.com/a"))==nil,(try? offset("-1",size:10))==nil,(try? resumableLocation("https://evil.example/a",base:URL(string:"https://test.supabase.co")!))==nil else{throw Failure("Autoteste local falhou.")};emit(["state":"local_tested","detail":"Validações locais de PKCE, HTTPS, origem do upload e offset aprovadas. Nenhuma conexão remota foi realizada."])
            default:let cloud=try Cloud(data);try await cloud.run(data)
            }
        }catch{emit(["state":"failed","detail":error is Failure ? error.localizedDescription:"Operação interrompida (\((error as NSError).domain), \((error as NSError).code)). Dados locais preservados; tente novamente."]);exit(1)}
    }
}
