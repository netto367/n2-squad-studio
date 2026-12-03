"""Build an offline preview with fictitious data and no network requests."""
from pathlib import Path
root=Path(__file__).parent
html=(root/'web/index.html').read_text();css=(root/'web/viewer.css').read_text();js=(root/'web/viewer.js').read_text()
start=js.index('async function api(');end=js.index('function updateCaptions(',start)
js=js[:start]+"""async function api(path='',data){
  if(path)throw new Error('Demonstração local; nenhuma informação enviada.');
  return {title:'Ajustes para o seu próximo treino',student:'Ana Oliveira · fictícia',professional:'Rafael Costa · fictício',message:'Observe a posição dos pés e o ritmo da descida. Faça uma pausa entre as séries.',duration:7.84,expires:0,demo:true,captions:{"language": "pt", "cues": [{"start": 0.0, "end": 6.02, "text": "Olá Ana, neste vídeo vamos ajustar o agachamento, mantenha os pés firmes no chão e"}, {"start": 6.02, "end": 7.08, "text": "faça o movimento"}, {"start": 7.08, "end": 7.84, "text": "de vagar."}]},media_url:'./demo.mp4',cover_url:'./demo.jpg'};
}
"""+js[end:]
js=js.replace("const token=location.hash.slice(1)||location.pathname.split('/')[2]||'';","const token='demo';")
js+="\n$('consent').disabled=true;\n"
html=html.replace('<link rel="stylesheet" href="/viewer.css">','<style>'+css+'</style>').replace('<script src="/viewer.js" defer></script>','').replace('/brand.png','../web/brand.png').replace('</body>','<script>'+js+'</script></body>')
(root/'preview/index.html').write_text(html)
