"""Generate an offline visual demonstration, separate from the real API page."""
from pathlib import Path
root=Path(__file__).parent
html=(root/'web/index.html').read_text()
css=(root/'web/viewer.css').read_text()
js=(root/'web/viewer.js').read_text()
start=js.index('async function api(');end=js.index('function commentCard',start)
js=js[:start]+'''const fixture={title:'Seu próximo passo no agachamento',student:'Ana Oliveira · fictícia',professional:'Rafael Costa · fictício',message:'Ana, observe o ritmo da descida e mantenha o apoio dos pés. Me conte em qual momento ficou com dúvida.',duration:12,expires:0,comments:[],demo:true};
async function api(path='',data){
  if(path==='/comments'){const comment={author:data.author,text:data.text,at:data.at};fixture.comments.push(comment);return comment;}
  if(path==='/events')throw new Error('Rastreamento indisponível na demonstração.');
  return fixture;
}
'''+js[end:]
js=js.replace("video.poster=base+'/cover';video.src=base+'/video';", "video.poster='./demo.jpg';video.src='./demo.mp4';")
js=js.replace("'Acesso até '+new Date(metadata.expires*1000).toLocaleDateString('pt-BR')", "'Demonstração visual · sem link online'")
js=js.replace("$('comment-status').textContent='Resposta salva.'", "$('comment-status').textContent='Resposta simulada nesta página. Não foi enviada.'")
js += "\n$('consent').disabled=true;$('tracking-status').textContent='Rastreamento indisponível nesta demonstração. As respostas somem ao recarregar a página.';\n"
html=html.replace('<link rel="stylesheet" href="/viewer.css">','<style>'+css+'</style>').replace('<script src="/viewer.js" defer></script>','')
html=html.replace('/brand.png','../web/brand.png').replace('PRÉVIA LOCAL <span>Dados de demonstração quando indicado · disponível apenas neste Mac</span>','DEMONSTRAÇÃO VISUAL <span>Vídeo fictício · respostas simuladas nesta página · sem envio</span>')
html=html.replace('● Acesso por link privado','● Exemplo com dados fictícios').replace('</body>','<script>'+js+'</script></body>')
(root/'preview/index.html').write_text(html)
print('Preview offline atualizado')
