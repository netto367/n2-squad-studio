# Legendas

No compartilhamento pela internet, o Studio gera legendas em português no próprio Mac com Whisper.cpp. Ao aluno, as legendas aparecem ativadas por padrão no player e podem ser desligadas ali. A transcrição roda antes do envio; o áudio não sai do computador para uma API. O vídeo e as legendas seguem para o backend do proprietário no compartilhamento normal.

## Preparar o Mac

Instale os programas necessários e baixe o modelo oficial multilíngue:

```sh
brew install whisper-cpp ffmpeg
python3 tools/setup-transcription.py
```

O modelo `ggml-base.bin` ocupa cerca de 148 MB e fica em `~/Library/Application Support/N2 Squad Studio/models/ggml-base.bin`. O `whisper-cli`, o `ffmpeg` e o modelo também podem ser localizados por `N2_WHISPER_CLI`, `N2_FFMPEG` e `N2_WHISPER_MODEL`; na ausência dessas variáveis, o Studio procura no `PATH`, `/opt/homebrew/bin` e `/usr/local/bin`.

## Resultado e privacidade

- A transcrição fica em cache local, associada ao conteúdo SHA-256 do vídeo, ao modelo e ao idioma, para evitar repetir o trabalho. Alterar ou substituir a fonte atualiza o cache.
- Vídeos sem faixa de áudio ficam sem legendas. Em faixas com silêncio, a transcrição pode produzir texto incorreto; confira o resultado ouvindo o vídeo.
- Falha na configuração ou na transcrição impede o compartilhamento e informa como corrigir.
- A transcrição pode errar nomes e palavras. Revise ouvindo o vídeo antes de compartilhar.
- As legendas acompanham o acesso ao vídeo nos snapshots privados do proprietário. A página só recebe esses metadados depois da verificação de acesso; não há migração de banco.
- Vídeos compartilhados anteriormente não ganham legendas automaticamente. Compartilhe novamente para gerar e incluir as legendas.
- A página oferece fundos preto, azul e branco. Em tela cheia no iOS, o estilo de legendas do sistema pode substituir essas cores.

O fluxo legado de compartilhamento local em Python ainda não oferece legendas. Esta configuração vale para o fluxo de compartilhamento pela internet.
