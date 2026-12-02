# N² Squad Studio · Design system 1.0

A interface usa superfícies foscas e claras, com um acento bordô sólido. Biblioteca, alunos, gravador, player, configurações e nuvem compartilham `src/design.rs`. O player web usa os mesmos valores em `sharing/web/viewer.css`.

| Token | Cor | Uso |
|---|---|---|
| BG | #FAFAFB | Conteúdo opaco |
| PANEL | #F2F2F4 | Navegação e grupos |
| CARD | #FFFFFF | Cartões, campos, janelas |
| LINE | #DADADE | Divisores e contornos |
| TEXT | #1D1D1F | Texto principal |
| MUTED | #636368 | Texto secundário legível |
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
