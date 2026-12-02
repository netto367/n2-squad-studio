# Isolamento das instalações

Cada dono usa seu projeto Supabase, seu projeto de hospedagem e seu domínio. O pacote público não contém configurações de nenhuma instalação existente.

O backend usa namespace `n2studio_*`, bucket privado e políticas RLS vinculadas ao usuário autenticado. Segredos de gerenciamento ficam no servidor; o aplicativo conserva apenas sua sessão no Keychain.

O coordenador valida a propriedade dos recursos, a equipe autorizada e o domínio antes de provisionar. Projetos do próprio coordenador não podem ser selecionados como instalação de outra pessoa. A preparação recusa um Studio existente com HTTP 409 antes de migrações. A recuperação explícita preserva o proprietário e compara a identidade do backend com o projeto Supabase selecionado.

Os testes locais simulam OAuth, replay, PKCE e recursos de donos diferentes. Verifique o comportamento também na sua infraestrutura antes de distribuir sua configuração de produção.
