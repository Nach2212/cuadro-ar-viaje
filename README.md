# Cuadro AR + NFC — Regalo de Navidad

Experiencia WebAR sin aplicaciones que al acercar el celular al chip NFC del cuadro abre una galería interactiva con música suave, hojas de otoño 3D (*momiji*), pines por ciudad y una carta secreta de Navidad al tocar el avión.

---

## 1. Estructura del proyecto

- `artwork/print/cuadro-definitivo.jpg` — Arte final listo para impresión (40 × 30 cm horizontal, papel Fine Art mate).
- `web/index.html` — Aplicación WebAR principal (compatible con iPhone Safari y Android Chrome).
- `web/compilar-target.html` — Asistente de 1 clic para generar `web/assets/target.mind`.
- `web/js/memories.js` — Textos, paradas, coordenadas, fotos y carta de Navidad.
- `web/photos/` — Carpetas listas para tus fotos reales (`bogota`, `mexico`, `hollywood`, `rio` y `tokio/{hello-kitty,naruto,acuario,samurai,hachiko}`).
- `web/audio/` — Opcional: `musica.mp3` (música de fondo) y `dedicatoria.mp3` (nota de voz en la carta). Si no agregas `musica.mp3`, la app reproduce automáticamente una melodía japonesa suave generada por Web Audio API.

---

## 2. Cómo agregar tus fotos y editar la carta

1. Copia tus fotos en formato `.jpg` o `.webp` dentro de `web/photos/` (por ejemplo: `web/photos/tokio/samurai/01.jpg`).
2. Abre `web/js/memories.js` y ajusta los nombres de archivo, fechas y descripciones (`caption`) de cada parada.
3. En la sección `christmasLetter` al final de `web/js/memories.js`, personaliza tu carta y firma de Navidad.
4. *(Opcional)* Si quieres música propia o una nota de voz, guarda `musica.mp3` y/o `dedicatoria.mp3` en `web/audio/`.

---

## 3. Probar en local y generar `target.mind`

Los navegadores requieren servidor HTTP/HTTPS para módulos ES y cámara. Desde esta carpeta ejecuta:

```powershell
npx serve web
```

1. Abre en tu navegador `http://localhost:3000/compilar-target.html` y haz clic en **"Generar y descargar target.mind"**.
2. Mueve el archivo descargado a `web/assets/target.mind`.
3. Abre `http://localhost:3000` para probar tanto **Explorar sin cámara** como **Apuntar al cuadro (AR)**.

---

## 4. Publicar gratis con HTTPS (necesario para cámara en el celular)

iOS Safari y Android Chrome exigen **HTTPS** para activar la cámara. Sube la carpeta `web/` a cualquiera de estas opciones gratuitas:

- **Cloudflare Pages:** entra a Pages → *Create a project* → *Direct Upload* → sube la carpeta `web/`.
- **Vercel:** ejecuta `npx vercel web --prod` desde la terminal.

Obtendrás una URL HTTPS permanente (por ejemplo `https://viaje-mama.pages.dev`).

---

## 5. Grabar el chip NFC y pegarlo en el cuadro

1. Instala la app gratuita **NFC Tools** en tu celular.
2. Ve a **Escribir → Añadir un registro → URL / URI** y pega la URL HTTPS publicada.
3. Acerca tu chip NFC (NTAG215 / NTAG216) para grabarlo.
4. Pega el chip por la parte trasera del cuadro (o detrás del passepartout), alineado exactamente detrás del símbolo **`N)))`** de la esquina inferior derecha.
5. En iPhone (XS o superior) solo hay que acercar la parte superior del teléfono; en Android, el centro trasero.
