# Instalar com um agente de programação

Copie o prompt abaixo. Faça login nos provedores pelo navegador e preencha segredos somente em arquivos privados ou no cofre do provedor. Não envie credenciais na conversa.

```text
Instale e configure o N² Squad Studio deste repositório:
https://github.com/netto367/n2-squad-studio

1. Obtenha o código atual da branch release/0.12.8. O marcador studio aponta para a entrega pública mais recente; registre o commit utilizado. Leia README.md, docs/NUVEM.md, docs/ISOLAMENTO.md, docs/WINDOWS.md e as instruções locais antes de executar mudanças. Preserve meus vídeos, configurações e projetos existentes.

2. Confira o sistema e os requisitos. O gravador implementado é para Mac Apple Silicon com macOS 15+, Xcode Command Line Tools, Rust, Python 3 e Node.js 22+. Windows ainda não tem captura nativa completa: não apresente a instalação como funcional nesse sistema. Não instale componentes pagos sem minha aprovação.

3. Compile com ./build.sh build --locked --features distribution. Execute ./build.sh test --locked e os testes de cloud com npm test no diretório cloud. Para empacotar, leia package.py e use uma identidade Apple válida e estável em N2_SIGNING_IDENTITY. Confira as identidades disponíveis sem expor dados privados. Não invente uma identidade, não contorne a verificação e não resete minhas permissões de captura. A assinatura de desenvolvimento não equivale à notarização. Se faltar certificado, informe esse bloqueio e continue a preparação da nuvem e as verificações independentes.

   Para preparar legendas locais, instale `whisper.cpp` e `ffmpeg` com `brew install whisper-cpp ffmpeg` e execute `python3 tools/setup-transcription.py`. O setup baixa o modelo multilíngue oficial `ggml-base.bin` (cerca de 148 MB). Legendas usam CPU local; não exigem API paga. Consulte `docs/LEGENDAS.md` para privacidade, preferências e limitações.

4. Use exclusivamente minhas contas Supabase e Vercel. Confirme o usuário e a equipe ativos. Prefira projetos novos e dedicados, sem reutilizar projetos de outros produtos. Mostre nomes e recursos concretos antes de criar recursos, aplicar migrações ou publicar. Não use contas, domínio, banco, sessões ou coordenador do autor. O desktop grava no computador; somente backend e página de visualização são hospedados.

5. Prepare a nuvem conforme docs/NUVEM.md, cloud/backend.env.example, cloud/bootstrap.config.example.json e cloud/bootstrap-cli.mjs. Execute node cloud/package.mjs para gerar os pacotes. O bootstrap distingue plano, preparação e publicação; --prepare pode modificar o projeto, portanto exige revisão e aprovação dos recursos. Use configuração privada fora do repositório com permissão 0600, estado 0700 e segredos aleatórios exclusivos. Não coloque tokens na linha de comando, em logs ou no chat. Antes de enviar um pacote, confira que ele não contém .env, .vercel, sessões ou arquivos privados.

6. Prepare as migrações, proprietário, autenticação e bucket privado com RLS usando os contratos atuais do código. Configure as variáveis no cofre do backend. Nunca exponha service role, segredos OAuth ou tokens de gerenciamento no aplicativo ou no navegador. Não desative RLS, autenticação, validação de certificados ou isolamento para fazer os testes passarem.

7. A configuração é feita por você, agente de instalação, fora da interface do aplicativo. Não use o assistente de conectar contas nem /api/setup/* como caminho obrigatório. Não registre integrações OAuth de gerenciamento para uma instalação individual. Use os recursos próprios revisados e o bootstrap de configuração local; preserve a autenticação do proprietário e a sessão individual no Keychain. Não crie um serviço central compartilhado.

8. Se eu disser “quero sincronizar minha conta” ou estiver instalando em outro Mac, pergunte apenas se é uma instalação nova ou existente e qual o endereço HTTPS, quando ainda não souber. Para instalação existente, identifique os mesmos projetos e proprietário, não crie recursos, não aplique migrações nem troque segredos. Use o helper nativo e o protocolo seguro de autorização do Studio para autorizar este Mac; leia native/CloudBridge.swift e cloud/connection.mjs. Faça a autorização necessária no navegador, sem copiar a sessão do outro Mac. Grave cloud.json com origem e identificador exclusivo desta instalação, usando os contratos de src/cloud.rs; marque a conexão como verificada somente após o helper confirmar o proprietário. Nunca coloque chaves de administração nesse arquivo. Feche o aplicativo enquanto configurar a conexão e só reabra após verificar o proprietário e preparar a recuperação. Recupere o catálogo antes de enviar alterações locais para não substituir informações existentes. Se o login existente falhar, investigue a resposta e corrija a causa; não direcione o usuário ao antigo conector Supabase que fica carregando. Para instalação nova, publique no projeto Vercel aprovado e valide o backend antes de configurar o Mac. Não altere nome, logo ou visual fora da seção de sincronização.

9. Instale o aplicativo compilado preservando os dados. Verifique permissões de tela, câmera e microfone no macOS. Teste uma gravação curta autorizada: dispositivos automáticos e escolha manual, prévia, câmera redonda/quadrada, pausa, retomada, finalização, janela principal oculta e controles fora do vídeo. Confira áudio e reprodução dentro do Studio. Verifique o arquivo em ~/Movies/N2 Studio/<aluno>/<pasta>/, favoritos, mostrar no Finder, exclusão para a Lixeira e atualização após remoção externa. Não apague meus vídeos para testar; use arquivos fictícios.

10. Publique um vídeo fictício no meu bucket privado e abra o link completo, incluindo seu identificador, em outra sessão. Valide reprodução, busca, velocidade, tela cheia, senha quando ativada, renovação da mídia, expiração e revogação. Confira celular em 320 e 390 pixels e em um aparelho físico se disponível. Verifique que abrir a página não registra telemetria sem consentimento. Excluir o original local não revoga a cópia remota; teste essas ações separadamente.

11. Entregue o caminho do app, commit utilizado, domínio configurado e resultado de cada teste. Diferencie o que funcionou no computador real, o que foi simulado e o que ficou bloqueado. Não declare tudo funcionando apenas porque compilou ou publicou. Não publique credenciais nem envie alterações ao meu GitHub sem pedido.
```

O prompt orienta a execução; permissões, certificados e registros dos provedores precisam estar disponíveis para concluir a instalação.
