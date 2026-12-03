# Compartilhamento local N²

Este adapter de desenvolvimento escuta **somente 127.0.0.1**. Não o exponha por túnel, redirecionamento de porta ou endereço público. Nenhum código deste diretório envia dados a provedores remotos.

No Studio, abra **Compartilhar**. A demonstração usa somente pessoas fictícias e um vídeo ilustrativo de 12 segundos. Para um vídeo existente, abra seu player e escolha **Preparar página do aluno**. O envio copia os bytes para armazenamento privado neste Mac; preserva o arquivo da biblioteca. A página é responsiva; o link loopback funciona apenas neste computador.

**Abrir demonstração visual** abre `preview/index.html` sem precisar de servidor. O player usa `preview/demo.mp4`; comentários são simulações em memória e desaparecem ao recarregar. Essa página não cria links nem registra visualizações.

Python 3, FFmpeg com libx264/AAC e ffprobe são necessários para o backend. O cliente encontra FFmpeg no PATH ou em `/opt/homebrew/bin`. O bundle inclui os scripts, página e vídeo fictício; Python e FFmpeg não são redistribuídos. Testado com o Python 3.9 do Xcode. Em outro Mac, essas dependências precisam ser instaladas antes de testar o servidor.

O Studio inicia o servidor sob demanda e recupera a mesma porta ao reiniciar. Os dados ficam em `app/data/sharing/`, excluído do Git: pastas 0700, arquivos 0600, chave profissional local em `admin.key`, SQLite com tokens de link armazenados por hash e senhas derivadas com PBKDF2-HMAC-SHA256/600.000 iterações e salt individual. O URL necessário para recuperar/copiar o link fica no arquivo de job privado; trate-o como credencial de acesso. Senhas de proteção passam por stdin, nunca por argumentos ou arquivos de job. Não há criptografia de disco própria.

O servidor continua ativo após fechar o Studio para permitir assistir no navegador. `python3 sharing/stop_local.py` encerra somente o processo confirmado pelo arquivo de runtime. Originais e links persistem; sessões de navegador precisam ser reabertas após reiniciar. Se a porta estiver ocupada por outro programa, o cliente falha com uma mensagem, preservando os dados.

```sh
# Testes reais dos handlers HTTP em streams de bytes, sem abrir porta:
python3 -m unittest discover -s sharing -p 'test_*.py'
# Integração TCP, somente em um ambiente que permita portas loopback:
N2_SHARING_TEST_HTTP=1 python3 -m unittest discover -s sharing -p 'test_*.py'
# Atualizar demonstração visual após alterar web/:
python3 sharing/build_preview.py
```

O protocolo testado em memória é o mesmo handler usado pelo servidor. Ele não comprova conexão TCP, execução pelo navegador ou comportamento no iPhone. Consulte `validation/COMPARTILHAMENTO.md` para os resultados desta sessão e `docs/COMPARTILHAMENTO.md` para produção, preços e limitações.
# Leitura HTTP · revisão 0.10.1

O corpo tem limite de espera por bytes de 30 segundos e prazo total de 300 segundos para vídeo (30 para JSON). EOF antes de Content-Length retorna 400; timeout retorna 408 e fecha a conexão. Upload interrompido fica em estado failed e o arquivo parcial é removido. O teste TCP de corpo truncado usa shutdown(SHUT_WR), mantendo a leitura da resposta aberta.

Execute `N2_SHARING_TEST_HTTP=1 python3 -m unittest discover -s app/sharing -p 'test_*.py' -v` na raiz do projeto para cobrir TCP real, incluindo envio lento e timeout. O modo padrão usa fluxos em memória; seus resultados não comprovam TCP real.
