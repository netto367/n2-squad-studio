# N² Squad Studio · Design system 1.1

A interface usa superfícies foscas e claras, com um acento bordô sólido. Biblioteca, alunos, gravador, player, configurações e nuvem compartilham `src/design.rs`. O player web usa os mesmos valores em `sharing/web/viewer.css`.

| Token | Cor | Uso |
|---|---|---|
| BG | #FAFAFA | Conteúdo opaco |
| PANEL | #F4F4F5 | Navegação e grupos |
| CARD | #FFFFFF | Cartões, campos, janelas |
| LINE | #E1E1E4 | Divisores e contornos |
| TEXT | #1C1C1E | Texto principal |
| MUTED | #65656C | Texto secundário legível |
| ACCENT | #912B42 | Ação principal, seleção, foco |
| ACCENT_SOFT | #F4E8EB | Fundo sólido da seleção |
| HOVER | #E8E8EC | Resposta ao ponteiro |
| DISABLED | #7B7B80 | Controle indisponível |

A tipografia proporcional é San Francisco, carregada do macOS sem redistribuir a fonte; nas outras plataformas há fallback do egui. Corpo e controles usam 13 pt, apoio 11–12 pt e títulos 23–24 pt. Espaçamentos usam 4/8 pt, margens principais de 16/24 pt, controles de 32–36 pt e raio de 6–10 pt. Ícones de navegação são vetores de 16 pt com traço de 1,35 pt. O monograma do aplicativo usa duas cores sólidas e transparência somente fora do contorno.

Hover usa preenchimento neutro, foco tem contorno do acento, seleção tem fundo claro e controles indisponíveis perdem interação e usam texto atenuado. Mensagens de erro têm texto explícito. Conteúdo e cartões mantêm alpha 255. Sombras decorativas e gradientes estão desativados.

## Composição macOS

Na revisão 0.10.2, `NSVisualEffectView` é irmã da `contentView` original, inserida em `contentView.superview` com `NSWindowBelow relativeTo:contentView`. Não há wrapper ou subview sobre o OpenGL. A lateral do egui deixa alpha zero somente quando a ponte confirma a hierarquia e as preferências permitem o material; conteúdo e cartões continuam opacos.

A faixa de 244 pt é convertida de `contentView.bounds` para a superview. Autoresize mantém altura e margem direita flexíveis; notificações de frame, bounds, resize e escala recalculam a faixa. O material não recebe cliques. A view original, sua camada GL e o responder do winit são preservados, inclusive o cast direto para `WinitView` usado pelo winit 0.30.13.

Reduzir Transparência, Aumentar Contraste, screenshots de framebuffer, hierarquia incompatível ou `N2_DISABLE_GLASS=1` selecionam o token PANEL sólido. Isso é fallback e não comprova vidro. O teste AppKit verifica geometria/hierarquia, mas a aparência final do material depende da inspeção da janela pelo WindowServer; veja [validação 0.10.2](validation/VIDRO-RLS-HTTP.md).

O screenshot antigo tinha alpha zero em toda a sidebar: o readback egui exportava pixels vazios que apareciam pretos no visualizador. Isso explica o artefato do framebuffer; a composição efetiva do WindowServer precisa de observação nativa separada. Não usar a prévia rasterizada de testes como captura de janela.

## Revisão Unslop

Direção: acompanhamento pessoal, com conteúdo claro e controles discretos. A gravação e o vídeo do aluno concentram a cor; a interface usa superfícies foscas, bordô sólido e a logo aprovada. A assinatura é a organização por aluno, presente na biblioteca e no destinatário do vídeo.

A revisão aplica escala de 4 px, controles de 36 pt no desktop e 44 px na web, cartões brancos e navegação com seleção bordô clara. Títulos redundantes e legendas decorativas foram reduzidos. Na web, as orientações ficam ao lado do vídeo acima de 900 px e abaixo dele nas telas menores. Os estados de erro, senha, foco, consentimento e redução de movimento permanecem.

Método de revisão: [Unslop, de Damir Sokolovsky](https://github.com/heydamir/unslop), CC BY 4.0. A marca e a logo N² existentes foram preservadas a pedido do proprietário.
