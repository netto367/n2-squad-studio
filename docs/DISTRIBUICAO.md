# Instalar e distribuir N² Squad Studio

## Instalação local

Extraia o ZIP completo. Ele contém `N2 Squad Studio.app` e `Instalar N2 Squad Studio.command`. Execute o instalador e abra o app em `~/Applications/N2 Squad Studio.app` pelo Finder. O instalador usa somente utilitários do macOS, não exige Rust, Python, Homebrew ou Xcode na máquina de destino.

A cópia é preparada em uma pasta temporária dentro de `~/Applications`, remove somente `com.apple.ResourceFork` e `com.apple.FinderInfo` da própria cópia, conservando quarentena e demais atributos e valida a assinatura antes de substituir o app instalado. Uma versão anterior fica em `.app.previous-<data>-<pid>` para reversão. Feche o app instalado antes de atualizar. O instalador não muda nem apaga a biblioteca em `~/Library/Application Support/N2 Squad Studio`, os vídeos, o Keychain ou as autorizações do macOS.

Se o diretório `dist` estiver em uma pasta sincronizada pelo iCloud, O File Provider pode reaplicar atributos do Finder e invalidar a assinatura estrita da `.app` nessa pasta. Por isso o ZIP extraído e instalado fora do iCloud é o artefato de teste. `validation/packaging-result.json` distingue a assinatura do arquivo transportável da assinatura da pasta sincronizada. Não use `xattr` em toda a pasta pessoal, nem desative Gatekeeper.

## Build e abertura local

O atalho `Abrir N2 Squad.command` abre somente `~/Applications/N2 Squad Studio.app`. Ele não recompila nem abre o bundle sincronizado em `dist`. Para compilar, assinar e instalar a versão nova no mesmo caminho, passe explicitamente uma identidade de certificado Apple:

```sh
N2_SIGNING_IDENTITY='Apple Development: NOME (TEAMID)' ./script/build_and_run.sh
```

`package.py` e o fluxo explícito de build recusam identidade ausente ou `-`; não produzem build ad hoc. O build extrai o ZIP validado em área temporária, instala pelo instalador para `~/Applications/N2 Squad Studio.app` e abre esse app. O bundle principal mantém `app.n2squad.studio`; o helper mantém `app.n2squad.studio.capture`. O empacotador assina helper de nuvem, captura e app. Assinaturas Apple Development com a mesma equipe, identificadores e caminho mantêm a identidade usada pelo macOS para autorização entre builds locais. O reset TCC confirmado foi restrito ao app `app.n2squad.studio`; após reinstalar o app assinado em `~/Applications`, as fontes voltaram a funcionar. Isso não comprova continuidade após trocar de equipe/certificado nem em outro Mac.

Feche o app normalmente antes de atualizar. O build verifica se o app está aberto antes de compilar e sai sem encerrá-lo, para preservar uma gravação ou edição ativa.

Apple Development atende aos testes locais neste Mac; não substitui Developer ID Application para distribuição fora da App Store. Assinaturas com certificado habilitam hardened runtime e incluem somente câmera/microfone nos executáveis que fazem a captura. Não há `get-task-allow`, sandbox desativado por ferramenta nem chave privada incluída no ZIP.

O identificador de bundle sozinho não garante continuidade de permissões. A assinatura ad hoc antiga mudava sua identidade efetiva com o binário. Conserve a mesma equipe de assinatura e o caminho estável entre testes. Ao mudar para Apple Development, o macOS pode pedir nova autorização para tela, câmera e microfone; a transição já foi resolvida para o app principal `app.n2squad.studio`. Não redefina TCC para tentar ocultar mudanças de identidade.

## Distribuição aos amigos

O pacote atual exige Mac Apple Silicon e macOS 15 ou superior. Outra arquitetura precisa de build próprio; não afirmar suporte universal.

Para entrega normal fora da App Store é necessário:

1. Certificado **Developer ID Application** com chave privada autorizado no Keychain do distribuidor.
2. Empacotar com essa identidade pelo nome completo; o script habilita runtime e timestamp seguro.
3. Submeter o ZIP com `xcrun notarytool submit ... --keychain-profile ... --wait`, após configurar a conta Apple de forma privada.
4. Com a aprovação, aplicar `xcrun stapler staple 'N2 Squad Studio.app'`, validar `stapler validate` e `spctl --assess --type execute --verbose=2` e gerar o ZIP definitivo a partir desse bundle com ticket.
5. Instalar e testar captura, reprodução e Keychain em outro Mac sem ferramentas de desenvolvimento.

O empacotador não submete à Apple, não cria certificados e não declara o pacote notarizado. Se só Apple Development ou ad hoc estiverem disponíveis, o estado permanece **revisão local**, mesmo quando `codesign --verify --deep --strict` passa. Nenhum procedimento aqui remove quarentena ou contorna um aviso de segurança.

## Validação do instalador

`python3 tools/test-install-studio.py` usa um bundle descartável assinado ad hoc. Confere instalação, atualização com backup, recusa de assinatura adulterada e preservação dos dados fictícios. Não é teste em outro Mac nem aprovação de Gatekeeper.
