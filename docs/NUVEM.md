# Nuvem própria

Não há cadastro separado por e-mail e senha no Studio. A autorização deste Mac usa o backend do proprietário. O código público não inclui projeto ou conta do autor.

A instalação é preparada pelo agente de programação seguindo INSTALAR-COM-IA.md. O aplicativo mostra o estado da sincronização; não oferece assistente de conexão com Supabase ou Vercel. A autorização do proprietário continua obrigatória, com sessão própria para cada Mac.

Para um segundo Mac, reutilize a instalação existente. Preserve os projetos, migrações e segredos. Recupere o catálogo antes de sincronizar alterações locais. Não copie o Keychain do primeiro Mac. Os endpoints antigos de configuração permanecem para compatibilidade, mas não são o caminho de instalação recomendado.

Use `backend.env.example` em `cloud/` como referência para configurar somente o servidor. Nunca coloque service role, tokens de gerenciamento ou client secrets no app ou em variáveis públicas do navegador. Sessões do Mac usam o Keychain.

## Preparação

1. Crie seus próprios projetos Supabase e Vercel.
2. Use o bootstrap local com credenciais privadas para preparar seus recursos; o registro de integrações OAuth de gerenciamento não é obrigatório para essa instalação individual.
3. Configure o backend com os valores do seu projeto e segredos gerados para essa instalação. Leia `cloud/bootstrap.config.example.json` e `cloud/bootstrap-cli.mjs` antes de provisionar; o CLI distingue preparação e publicação.
4. Empacote os adaptadores com `node cloud/package.mjs`. A saída fica em `cloud/prepared/` e não deve receber seus arquivos de sessão ou configuração local.
5. Autorize o Mac pelo protocolo do backend e configure cloud.json conforme src/cloud.rs. Confirme o proprietário com o helper antes de ativar a sincronização.

Esse processo ainda exige configuração técnica; a distribuição pública não oferece um serviço central pronto. Netlify possui adaptadores no código, mas seu fluxo automático com funções não está finalizado.

## Vídeos e links

O app salva o original no disco. Compartilhar envia uma cópia H.264/AAC e uma capa para um bucket privado; o link só é liberado após confirmação. A página obtém URLs temporárias de mídia. Revogação e expiração são conferidas no servidor. Bytes já baixados pelo destinatário não podem ser recolhidos.

No fluxo de compartilhamento pela internet, legendas são geradas no Mac com Whisper.cpp antes do envio. O áudio do vídeo não é enviado a um serviço de transcrição; o backend recebe os dados das legendas junto do compartilhamento normal, sob o acesso privado do proprietário. Veja [LEGENDAS.md](LEGENDAS.md) para configuração, cache e limites. O fluxo legado de compartilhamento local em Python ainda não inclui legendas.

Excluir um arquivo local não exclui sua cópia remota nem revoga o link. Os limites e custos dependem dos recursos contratados pelo dono. Os testes locais simulam OAuth e APIs de gerenciamento; eles não comprovam a configuração de uma conta real.
