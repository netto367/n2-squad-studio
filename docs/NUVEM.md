# Nuvem própria

Não há cadastro separado por e-mail e senha no Studio. A autorização ocorre nos provedores e requer os registros OAuth correspondentes. O instalador público não inclui coordenador, projeto ou conta do autor.

A tela de configuração usa `/api/setup/*`. Ela valida os projetos autorizados, o domínio HTTPS e o proprietário antes de preparar uma instalação. A publicação exige uma ação explícita na tela de revisão. Para recuperar uma instalação existente, selecione os mesmos recursos e use a ação de recuperação; ela não migra tabelas nem troca os segredos existentes.

Use `backend.env.example` em `cloud/` como referência para configurar somente o servidor. Nunca coloque service role, tokens de gerenciamento ou client secrets no app ou em variáveis públicas do navegador. Sessões do Mac usam o Keychain.

## Preparação

1. Crie seus próprios projetos Supabase e Vercel.
2. Registre as integrações OAuth, seus escopos e callbacks nas plataformas; as autorizações de cada dono serão feitas no navegador.
3. Configure o backend com os valores do seu projeto e segredos gerados para essa instalação. Leia `cloud/bootstrap.config.example.json` e `cloud/bootstrap-cli.mjs` antes de provisionar; o CLI distingue preparação e publicação.
4. Empacote os adaptadores com `node cloud/package.mjs`. A saída fica em `cloud/prepared/` e não deve receber seus arquivos de sessão ou configuração local.
5. Defina o endereço HTTPS do seu coordenador na tela de configuração do app. Uma compilação própria também pode definir `N2_SETUP_BROKER`.

Esse processo ainda exige configuração técnica; a distribuição pública não oferece um serviço central pronto. Netlify possui adaptadores no código, mas seu fluxo automático com funções não está finalizado.

## Vídeos e links

O app salva o original no disco. Compartilhar envia uma cópia H.264/AAC e uma capa para um bucket privado; o link só é liberado após confirmação. A página obtém URLs temporárias de mídia. Revogação e expiração são conferidas no servidor. Bytes já baixados pelo destinatário não podem ser recolhidos.

Excluir um arquivo local não exclui sua cópia remota nem revoga o link. Os limites e custos dependem dos recursos contratados pelo dono. Os testes locais simulam OAuth e APIs de gerenciamento; eles não comprovam a configuração de uma conta real.
