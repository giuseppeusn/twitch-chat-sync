# Twitch Chat Sync for YouTube

[![Manifest V3](https://img.shields.io/badge/Manifest-V3-9146FF?style=flat-square)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat-square)](LICENSE)
[![100% Client-Side](https://img.shields.io/badge/Arquitetura-100%25%20client--side-blue?style=flat-square)](#como-funciona)
[![Sponsor](https://img.shields.io/badge/Sponsor-GitHub%20Sponsors-ea4aaa?style=flat-square&logo=githubsponsors&logoColor=white)](https://github.com/sponsors/giuseppeusn)

[English](README.md) | **Português (BR)** | [Español](README.es.md)

Extensão para Google Chrome (Manifest V3) que descobre automaticamente a minutagem exata de um corte do YouTube dentro de um VOD da Twitch e exibe o chat sincronizado ao lado do player — **100% client-side, sem backend**.

[![Chrome Web Store](https://img.shields.io/badge/Chrome_Web_Store-Instalar-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/twitch-chat-sync-for-yout/kjpbiklnloecgfpondajpddpfnnpomge)
[![Download da Release](https://img.shields.io/badge/GitHub_Release-Baixar_ZIP-9146FF?style=for-the-badge&logo=github&logoColor=white)](https://github.com/giuseppeusn/twitch-chat-sync/releases/latest)

---

## Funcionalidades

- **Descoberta automática de VOD (experimental):** busca e ranqueia automaticamente VODs candidatas da Twitch para o vídeo atual do YouTube com um clique no botão **Auto**.
- **Sincronização visual automática:** compara os storyboards do YouTube e da Twitch usando assinatura visual híbrida (NCC `16×16` + dHash `8×8` H+V + RGB L1) com normalização por z-score duplo.
- **Detecção de cortes editados:** usa programação dinâmica de Viterbi esparso para detectar cortes no vídeo do YouTube e manter o chat alinhado em cada segmento.
- **Suporte a lives divididas em múltiplas VODs:** detecta automaticamente interrupções na transmissão e alterna o chat entre VODs consecutivas da Twitch.
- **Refinamento multi-âncora (±1s):** refina o alinhamento diretamente nos frames do player `<video>` do YouTube para precisão de ±1 segundo.
- **Chat fiel à Twitch:** suporte a badges globais e do canal da Twitch, emotes nativos da Twitch, **BetterTTV (BTTV)**, **7TV** e **FrankerFaceZ (FFZ)**, com links clicáveis de autor/VOD e preview de emotes.
- **Ajuste fino e controles:** botões de ajuste manual por segmento (`-30s`, `-5s`, `-1s`, `+1s`, `+5s`, `+30s`), pausa inteligente de auto-scroll e carregamento sob demanda ao avançar ou retroceder.
- **Interface personalizável:** tema escuro inspirado na Twitch com ajuste de tamanho de fonte, preview ao vivo, opção de ocultar minutagem, filtro de mensagens de inscrição e modo de exibição do vídeo durante o sync (`Blur` ou `Ocultar`).
- **Cache de 7 dias:** salva automaticamente o VOD vinculado, estado da sincronização e ajustes manuais por vídeo do YouTube (com limpeza opcional ao finalizar o vídeo).
- **Suporte a múltiplos idiomas:** internacionalização nativa do Chrome (`en`, `pt_BR`, `es`).

---

## Apoie o projeto

Esta extensão é gratuita, de código aberto e não possui anúncios nem rastreamento. Se você gosta de usá-la e quer ajudar a mantê-la ativa, atualizada com mudanças da Twitch e do YouTube e recebendo melhorias contínuas, considere apoiar através do [GitHub Sponsors](https://github.com/sponsors/giuseppeusn). Você também pode ajudar deixando uma estrela no repositório, reportando problemas ou compartilhando com outras pessoas.

[![Apoiar no GitHub Sponsors](https://img.shields.io/badge/Sponsor-giuseppeusn-ea4aaa?style=for-the-badge&logo=githubsponsors&logoColor=white)](https://github.com/sponsors/giuseppeusn)

---

## Instalação

### Opção 1: Chrome Web Store

<a href="https://chromewebstore.google.com/detail/twitch-chat-sync-for-yout/kjpbiklnloecgfpondajpddpfnnpomge">
  <img src="assets/badges/chrome-web-store-pt-br.svg" alt="Baixar na Chrome Web Store" height="58">
</a>

### Opção 2: baixar a release pronta

1. Baixe o arquivo `.zip` mais recente em [GitHub Releases](https://github.com/giuseppeusn/twitch-chat-sync/releases/latest) e extraia a pasta.
2. Abra o Google Chrome e acesse `chrome://extensions`.
3. Ative o **Modo do desenvolvedor** no canto superior direito.
4. Clique em **Carregar sem compactação** (_Load unpacked_) e selecione a pasta extraída.

### Opção 3: clonar o repositório

1. Clone este repositório:
   ```bash
   git clone https://github.com/giuseppeusn/twitch-chat-sync.git
   ```
2. Abra o Google Chrome e acesse `chrome://extensions`.
3. Ative o **Modo do desenvolvedor** no canto superior direito.
4. Clique em **Carregar sem compactação** (_Load unpacked_) e selecione a pasta raiz do projeto (`twitch-chat-sync`).

---

## Como usar

1. Abra qualquer vídeo no YouTube (`/watch?v=...`).
2. Clique no ícone da extensão **Twitch Chat Sync** na barra do Chrome (ou no botão de alternância no cabeçalho do player do YouTube) para abrir o painel.
3. Cole o link do VOD da Twitch (ex.: `https://www.twitch.tv/videos/123456789`) ou o ID do VOD — ou clique no botão **Auto** para usar a descoberta automática experimental.
4. Clique em **Sincronizar** (ou pressione `Enter`) e aguarde alguns segundos enquanto os storyboards são alinhados.
5. Aproveite o chat sincronizado. Use os botões `-30s` / `+30s` caso precise de pequenos ajustes manuais.

---

## Como funciona

1. **Service worker (`src/background/`):** realiza requisições cross-origin para a API GraphQL da Twitch (`gql.twitch.tv/gql`), páginas do YouTube, BTTV, 7TV e FFZ, convertendo sprites e emotes/badges em data URLs para evitar bloqueios de CORS/CSP.
2. **Content script (`src/content/`):** extrai assinaturas visuais anti-aliasing dos storyboards, executa alinhamento global de Stouffer + segmentação Viterbi, refina o offset no `<video>` e renderiza o chat sincronizado aos eventos `timeupdate` e `seeked`.

Para detalhes técnicos, consulte [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) e [docs/SYNC_ALGORITHM.md](docs/SYNC_ALGORITHM.md).

---

## Problemas conhecidos

### Desvio de timeline do storyboard em VODs muito longas (diferença de 2–4 min)

- **Quando acontece:** Ocasionalmente, em VODs muito longas da Twitch (ex.: 10h–15h+), o chat sincronizado pode aparecer deslocado em alguns minutos mesmo quando a confiança visual do alinhamento é alta (90%+). Vídeos longos no YouTube (2h+) divididos em vários segmentos também podem demorar mais para sincronizar por baixarem ~800+ frames de storyboard e executarem *seeks* multi-âncora em cada segmento.
- **Por que acontece:** A Twitch limita o storyboard da VOD (`seekPreviewsURL`) a no máximo **200 frames**, independentemente da duração da live, assumindo espaçamento linear entre miniaturas. Em VODs de 10h–15h+, cada thumbnail fica espaçada por 3–4+ minutos, e descontinuidades na transmissão (quedas/reconexões, inserção de anúncios ou reprocessamento de trechos mutados por copyright) podem acumular um desvio entre o índice de tempo do storyboard e o relógio real do vídeo/chat. Como a extensão alinha o YouTube com o storyboard da Twitch, ela encontra o ponto visual exato do storyboard — que já está deslocado em relação ao chat.
- **Em que casos pode aparecer:** Trechos avançados (ex.: 10h+) em VODs muito longas, lives com quedas de conexão ou pausas para anúncios no meio da transmissão, e VODs com trechos mutados/reprocessados antes do momento assistido.
- **Por que não é viável adotar outra solução (validação via HLS):** Validar o offset contra o stream HLS bruto da Twitch (`.m3u8` / `.ts` via `PlaybackAccessToken`, `usher.ttvnw.net` e `WebCodecs VideoDecoder`) exigiria fazer *demux* de vídeo em JavaScript puro sem bibliotecas externas, baixar vários megabytes de segmentos `.ts` em vez de ~250–450 KB de *sprite sheets* (deixando a sincronização bem mais lenta e pesada), depender de tokens internos mais frágeis da Twitch e ainda falharia em VODs exclusivas para inscritos (*sub-only*).
- **Contorno:** Utilize o **ajuste manual** no painel da extensão; o valor ajustado fica salvo automaticamente para aquele vídeo do YouTube.

---

## Reportar problemas e feedback

O **Twitch Chat Sync for YouTube** é mantido atualmente por **uma única pessoa** e está em constante evolução. Como a extensão opera com **zero telemetria ou rastreamento**, o seu feedback e os reportes de falhas são essenciais para identificar cenários reais que são difíceis de perceber sozinho (como VODs não encontradas pelo auto-discovery, cortes não detectados, travamentos, bugs visuais na interface, etc.) e tornar a extensão melhor a cada dia.

Você pode relatar **qualquer tipo de problema** — não apenas falhas de sincronização, mas também travamentos, erros visuais, problemas de desempenho ou sugestões de melhoria. Toda ajuda é muito bem-vinda!

### Como reportar um problema

1. **Diretamente pela extensão (recomendado):**
   - Quando a extensão detecta que o auto-discovery falhou mas a sincronização manual funcionou, ou quando você faz um ajuste manual alto (`±10s` ou mais), um alerta é exibido com as opções **Reportar no GitHub** e **Copiar reporte**.
   - Você também pode clicar em **Configurações → Reportar problema** a qualquer momento para escolher entre:
     - **Reportar no GitHub:** abre uma issue já pré-preenchida com os links públicos dos vídeos e o diagnóstico da sincronização.
     - **Copiar diagnóstico:** copia o relatório completo em Markdown/JSON (incluindo os logs recentes `[TwitchChatSync]`) para a área de transferência.
     - **Baixar `.json`:** baixa o arquivo `tcs-report-*.json` completo (com logs) para você arrastar e anexar diretamente na issue do GitHub.
2. **Diretamente pelo GitHub:**
   - Abra uma nova issue usando o template [Sync / Discovery Report](.github/ISSUE_TEMPLATE/sync-report.yml) em [GitHub Issues](https://github.com/giuseppeusn/twitch-chat-sync/issues/new/choose) informando o link do YouTube, o link da VOD da Twitch (se souber) e, se possível, o diagnóstico gerado pela extensão.

---

## Privacidade

Esta extensão opera **100% client-side**. Nenhum dado de usuário, histórico ou telemetria é coletado ou enviado a servidores externos. Configurações e cache ficam armazenados apenas localmente no navegador.

---

## Licença

Distribuído sob a [Licença MIT](LICENSE).
