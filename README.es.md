# Twitch Chat Sync for YouTube

[![Manifest V3](https://img.shields.io/badge/Manifest-V3-9146FF?style=flat-square)](https://developer.chrome.com/docs/extensions/mv3/intro/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat-square)](LICENSE)
[![100% Client-Side](https://img.shields.io/badge/Arquitectura-100%25%20client--side-blue?style=flat-square)](#cómo-funciona)
[![Sponsor](https://img.shields.io/badge/Sponsor-GitHub%20Sponsors-ea4aaa?style=flat-square&logo=githubsponsors&logoColor=white)](https://github.com/sponsors/giuseppeusn)

[English](README.md) | [Português (BR)](README.pt-BR.md) | **Español**

Una extensión de Chrome (Manifest V3) que descubre automáticamente el minuto exacto de un video de YouTube dentro de un VOD de Twitch y muestra el chat sincronizado junto al reproductor — **100% client-side y sin backend**.

[![Chrome Web Store](https://img.shields.io/badge/Chrome_Web_Store-Instalar-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white)](https://chromewebstore.google.com/detail/twitch-chat-sync-for-yout/kjpbiklnloecgfpondajpddpfnnpomge)
[![Descargar Release](https://img.shields.io/badge/GitHub_Release-Descargar_ZIP-9146FF?style=for-the-badge&logo=github&logoColor=white)](https://github.com/giuseppeusn/twitch-chat-sync/releases/latest)

---

## Características

- **Detección automática de VOD (experimental):** busca y clasifica automáticamente los VODs candidatos de Twitch para el video actual de YouTube con un clic en el botón **Auto**.
- **Sincronización visual automática:** compara los storyboards de YouTube y Twitch mediante una firma visual híbrida (NCC `16×16` + dHash `8×8` H+V + RGB L1) con normalización z-score doble.
- **Detección de cortes editados:** utiliza programación dinámica de Viterbi disperso para detectar cortes en videos de YouTube y mantener el chat alineado en cada segmento.
- **Soporte para directos divididos en múltiples VODs:** detecta automáticamente interrupciones en la transmisión y cambia el chat entre VODs consecutivos de Twitch.
- **Refinamiento multi-ancla (±1s):** refina la alineación directamente contra los fotogramas del reproductor `<video>` de YouTube.
- **Chat fiel a Twitch:** compatible con insignias globales y de canal de Twitch, emotes nativos de Twitch, **BetterTTV (BTTV)**, **7TV** y **FrankerFaceZ (FFZ)**, con enlaces clicables de autor/VOD y vista previa de emotes.
- **Ajuste fino y controles:** ajuste manual por segmento (`-30s`, `-5s`, `-1s`, `+1s`, `+5s`, `+30s`), pausa inteligente de desplazamiento automático y carga bajo demanda.
- **Interfaz personalizable:** modo oscuro inspirado en Twitch con tamaño de texto ajustable, vista previa en vivo, marcas de tiempo, filtro de suscripciones y modo de superposición durante la sincronización (`Desenfocar` u `Ocultar`).
- **Caché de 7 días:** recuerda automáticamente el VOD vinculado, el estado de sincronización y los ajustes manuales para cada video de YouTube (con limpieza opcional al finalizar el video).
- **Soporte multilingüe:** internacionalización nativa de Chrome (`en`, `pt_BR`, `es`).

---

## Apoya el proyecto

Esta extensión es gratuita, de código abierto y no tiene anuncios ni rastreo. Si te resulta útil y quieres ayudar a mantenerla activa, actualizada frente a cambios de Twitch y YouTube y con mejoras continuas, considera convertirte en patrocinador en [GitHub Sponsors](https://github.com/sponsors/giuseppeusn). También puedes apoyar dejando una estrella en el repositorio, reportando errores o compartiéndola con otras personas.

[![Apoyar en GitHub Sponsors](https://img.shields.io/badge/Sponsor-giuseppeusn-ea4aaa?style=for-the-badge&logo=githubsponsors&logoColor=white)](https://github.com/sponsors/giuseppeusn)

---

## Instalación

### Opción 1: Chrome Web Store

<a href="https://chromewebstore.google.com/detail/twitch-chat-sync-for-yout/kjpbiklnloecgfpondajpddpfnnpomge">
  <img src="assets/badges/chrome-web-store-es.svg" alt="Descargar en Chrome Web Store" height="58">
</a>

### Opción 2: descargar la última release

1. Descarga el archivo `.zip` más reciente desde [GitHub Releases](https://github.com/giuseppeusn/twitch-chat-sync/releases/latest) y extráelo.
2. Abre Google Chrome y ve a `chrome://extensions`.
3. Activa el **Modo de desarrollador** en la esquina superior derecha.
4. Haz clic en **Cargar descomprimida** (_Load unpacked_) y selecciona la carpeta extraída.

### Opción 3: clonar el repositorio

1. Clona este repositorio:
   ```bash
   git clone https://github.com/giuseppeusn/twitch-chat-sync.git
   ```
2. Abre Google Chrome y ve a `chrome://extensions`.
3. Activa el **Modo de desarrollador** en la esquina superior derecha.
4. Haz clic en **Cargar descomprimida** (_Load unpacked_) y selecciona la carpeta raíz del proyecto (`twitch-chat-sync`).

---

## Cómo usar

1. Abre cualquier video de YouTube (`/watch?v=...`).
2. Haz clic en el icono de **Twitch Chat Sync** en la barra de Chrome (o en el botón del encabezado del reproductor de YouTube) para abrir el panel.
3. Pega el enlace del VOD de Twitch (ej.: `https://www.twitch.tv/videos/123456789`) o su ID — o haz clic en el botón **Auto** para probar la detección automática experimental.
4. Haz clic en **Sincronizar** (o presiona `Enter`) y espera unos segundos mientras se alinean los storyboards.
5. Disfruta del chat sincronizado. Usa los botones `-30s` / `+30s` si necesitas ajustes manuales.

---

## Cómo funciona

1. **Service worker (`src/background/`):** realiza las peticiones cross-origin a Twitch GraphQL (`gql.twitch.tv/gql`), páginas de YouTube, BTTV, 7TV y FFZ, convirtiendo sprites e imágenes en data URLs para evitar restricciones CORS/CSP.
2. **Content script (`src/content/`):** extrae firmas visuales anti-aliasing de los storyboards, ejecuta alineación global Stouffer + segmentación Viterbi, refina el desplazamiento en `<video>` y renderiza el chat en sincronía con `timeupdate` y `seeked`.

Para más detalles técnicos, consulta [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) y [docs/SYNC_ALGORITHM.md](docs/SYNC_ALGORITHM.md).

---

## Problemas conocidos

### Desfase de línea temporal del storyboard en VODs muy largos (diferencia de 2–4 min)

- **Cuándo ocurre:** Ocasionalmente, en VODs muy largos de Twitch (p. ej. 10h–15h+), el chat sincronizado puede aparecer desplazado unos minutos incluso cuando la confianza visual es alta (90%+). Videos largos de YouTube (2h+) con múltiples segmentos también pueden tardar más en sincronizar al descargar ~800+ fotogramas de storyboard y ejecutar *seeks* multiancla en cada segmento.
- **Por qué ocurre:** Twitch limita el storyboard del VOD (`seekPreviewsURL`) a un máximo de **200 fotogramas** sin importar la duración del directo, asumiendo un espaciado lineal entre miniaturas. En VODs de 10h–15h+, cada miniatura queda separada por 3–4+ minutos, y las discontinuidades de la transmisión (caídas/reconexiones, anuncios o segmentos silenciados por copyright reprocesados) pueden acumular un desfase entre el índice temporal del storyboard y el reloj real del video/chat. Como la extensión alinea YouTube contra el storyboard de Twitch, encuentra el punto visual exacto del storyboard, que ya está desplazado respecto al chat.
- **En qué casos puede aparecer:** Tramos avanzados (p. ej. 10h+) en VODs muy largos, directos con desconexiones o cortes publicitarios intermedios y VODs con tramos silenciados/reprocesados antes del clip.
- **Por qué no es viable otra solución (validación vía HLS):** Validar el desplazamiento contra el flujo HLS real de Twitch (`.m3u8` / `.ts` mediante `PlaybackAccessToken`, `usher.ttvnw.net` y `WebCodecs VideoDecoder`) requeriría hacer *demux* de video en JavaScript puro sin librerías externas, descargar varios megabytes de segmentos `.ts` en lugar de ~250–450 KB de *sprite sheets* (volviendo la sincronización mucho más lenta y pesada), depender de tokens privados más frágiles y fallaría en VODs exclusivos para suscriptores (*sub-only*).
- **Solución temporal:** Usa el **ajuste manual** en el panel de la extensión; el ajuste se guarda automáticamente para ese video de YouTube.

---

## Reportar problemas y comentarios

**Twitch Chat Sync for YouTube** es mantenido actualmente por **una sola persona** y sigue evolucionando cada día. Como la extensión funciona con **cero telemetría ni rastreo**, los reportes de fallos y comentarios de la comunidad son fundamentales para detectar casos reales difíciles de encontrar en solitario (como VODs omitidos por la detección automática, cortes no detectados, bloqueos, errores visuales, etc.) y mejorar la extensión continuamente.

Puedes reportar **cualquier tipo de problema** — no solo fallos de sincronización, sino también bloqueos, errores visuales, problemas de rendimiento o sugerencias. ¡Cualquier aporte es siempre bienvenido!

### Cómo reportar un problema

1. **Directamente desde la extensión (recomendado):**
   - Si la extensión detecta que la búsqueda automática falló pero la sincronización manual funcionó, o si realizas un ajuste manual alto (`±10s` o más), aparecerá una alerta con las opciones **Reportar en GitHub** y **Copiar reporte**.
   - También puedes ir a **Configuración → Reportar problema** en cualquier momento para elegir entre:
     - **Reportar en GitHub:** abre un issue prellenado con los enlaces públicos de los videos y el diagnóstico de sincronización.
     - **Copiar diagnóstico:** copia el reporte completo en Markdown/JSON (incluidos los logs recientes `[TwitchChatSync]`) al portapapeles.
     - **Descargar `.json`:** descarga el archivo completo `tcs-report-*.json` (con logs) para arrastrarlo y adjuntarlo directamente al issue en GitHub.
2. **Directamente en GitHub:**
   - Abre un nuevo issue usando la plantilla [Sync / Discovery Report](.github/ISSUE_TEMPLATE/sync-report.yml) en [GitHub Issues](https://github.com/giuseppeusn/twitch-chat-sync/issues/new/choose) e incluye el enlace de YouTube, el enlace del VOD de Twitch (si lo conoces) y el archivo o JSON de diagnóstico si está disponible.

---

## Privacidad

Esta extensión funciona **100% client-side**. No se recopilan ni envían datos de usuario, historial ni telemetría a ningún servidor externo.

---

## Licencia

Distribuido bajo la [Licencia MIT](LICENSE).
