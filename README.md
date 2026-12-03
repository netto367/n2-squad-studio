# N² Squad Studio

<img src="assets/AppIcon.png" width="128" alt="Ícone atual do N² Squad Studio">

Aplicativo para gravar tela, câmera e áudio, organizar vídeos por aluno e compartilhar por uma página própria.

## Instalar pelo código

Esta entrega contém somente o código-fonte. Não há instalador pronto publicado.

Use o [prompt de instalação](INSTALAR-COM-IA.md) com seu agente de programação para compilar no seu computador e configurar seus próprios projetos Supabase e Vercel.

O aplicativo desktop é para Mac Apple Silicon/macOS 15+. Hospede apenas o backend e a página dos vídeos; o gravador roda no computador. Windows ainda exige implementação nativa: veja [estado do Windows](docs/WINDOWS.md).

## Recursos desta versão

- Gravação de tela ou janela, câmera e microfone; opção de áudio do sistema.
- Seleção automática de dispositivos externos, com escolha manual.
- Câmera quadrada ou redonda, prévia, pausa e retomada.
- Janela principal oculta ao iniciar; controles flutuantes excluídos da captura.
- Player na própria janela, com pausa, posição e velocidade.
- Biblioteca por aluno e pasta; favoritos, mostrar no Finder e exclusão para a Lixeira.
- Reconciliação de vídeos removidos pelo Finder quando a pasta continua acessível.
- Legendas opcionais para vídeos compartilhados pela internet, ativadas por padrão e transcritas localmente. Veja [legendas](docs/LEGENDAS.md) para instalar e conhecer os limites.

Vídeos são gravados em `~/Movies/N2 Studio/<aluno>/<pasta>/`. Editar gera outra versão e preserva o original. Excluir localmente não revoga links publicados.

A página compartilhada destaca o vídeo e a orientação do profissional, com reprodução inline, velocidade e tela cheia. O formulário de comentários foi removido. A prévia local usa dados fictícios.

## Nuvem e privacidade

**Este repositório não inclui contas, banco, vídeos, sessões, chaves ou configurações de hospedagem do autor.** Cada instalação usa os recursos do seu dono.

A gravação funciona localmente. Para compartilhar pela internet, configure seu backend e seu projeto Supabase e Vercel. O coordenador de configuração vem vazio no pacote público; não existe um serviço compartilhado pré-configurado. O agente configura seus recursos e autoriza cada Mac fora da interface; o app mostra apenas o estado da sincronização. A hospedagem pode ter custos conforme o plano contratado por cada pessoa.

Exemplos de variáveis ficam em `cloud/backend.env.example`. Segredos permanecem no servidor e as sessões do Mac usam o Keychain. Veja [configuração da nuvem](docs/NUVEM.md) e [isolamento](docs/ISOLAMENTO.md). A integração Netlify não está pronta para o fluxo automático desta versão.

## Compilar

Com Xcode Command Line Tools, Rust e Python 3 instalados:

```sh
./build.sh build --locked --features distribution
N2_SIGNING_IDENTITY="Apple Development: SEU NOME (TEAMID)" python3 package.py
```

O código pode ser compilado com sua própria identidade de assinatura. A compilação Mac precisa ser validada no computador de destino.

Para configurar um coordenador próprio durante a compilação, defina `N2_SETUP_BROKER` com sua origem HTTPS antes do build. Nunca inclua chaves secretas no aplicativo.

## Verificações

```sh
./build.sh test --locked
cd cloud && npm test
```

O teste nativo de player usa um arquivo fictício local:

```sh
xcrun clang -fobjc-arc -mmacosx-version-min=15.0 native/tests/InlinePlayerTest.m -framework AppKit -framework AVKit -framework AVFoundation -framework CoreMedia -o /tmp/n2-player-test
/tmp/n2-player-test caminho/para/video-ficticio.mp4
```

Captura, dispositivos e autorizações precisam de uma sessão gráfica de macOS. Não existe certificação de compatibilidade com todos os dispositivos. A instalação precisa ser conferida no computador de destino.

## Código e licença

O [código-fonte desta entrega](https://github.com/netto367/n2-squad-studio/tree/studio) está público, com PR para `main`. O merge depende da revisão do mantenedor.

O código original é disponibilizado sob MIT. As marcas, nomes e imagens de identidade do N² Squad Studio não são licenciados para uso como identidade de outros produtos. Licenças das dependências estão em `licenses/`.
