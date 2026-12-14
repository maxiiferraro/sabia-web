# SABIA · Página web + formulario de contacto por WhatsApp

Página de SABIA (frontend) y un backend Node/Express que recibe las consultas del formulario y las lleva al WhatsApp **+54 9 383 543-0927**.

![Formulario](preview/1-formulario.png)

## Cómo funciona

El visitante completa el formulario y toca **Enviar**. El backend valida la consulta y responde con un link **wa.me** al número de SABIA con el mensaje ya escrito. Se abre WhatsApp y el visitante solo toca "Enviar".

No hace falta ninguna cuenta ni credencial: funciona apenas lo levantás.

![Modo wa.me](preview/2-modo-link-wame.png)

## Levantarlo

Requiere Node 18 o superior.

```bash
cp .env.example .env     # opcional: los valores por defecto ya sirven
npm install
npm start                # http://localhost:3000
```

El backend sirve la página (`public/index.html`) y la API (`POST /api/contact`) en el mismo dominio.

## Configuración (`.env`)

| Variable | Para qué |
|---|---|
| `PORT` | Puerto (default `3000`). |
| `WHATSAPP_TO` | Número que recibe las consultas, sin `+` ni espacios. Default `5493835430927`. |
| `ALLOWED_ORIGINS` | Dominios extra que pueden llamar a la API, separados por coma. |
| `TRUST_PROXY` | `1` si corre detrás de un proxy (Render, Railway, Nginx). |

Si la página se aloja en otro dominio que el backend, cambiá `endpoint` en `CONTACT_CONFIG` dentro de `public/index.html` por la URL completa de la API y agregá ese dominio a `ALLOWED_ORIGINS`.

## Estructura

```
public/index.html     Página (bundle React autocontenido)
public/assets/        Logo
server.js             Backend Express: sirve la página + POST /api/contact
.env.example          Variables de ejemplo (el .env real nunca se sube)
preview/              Capturas
```

## Seguridad incluida

- **Rate limit:** 5 envíos cada 15 min por IP.
- **Anti-spam:** campo honeypot oculto, rechazo si el formulario se completa en menos de 3 s, máximo 2 links por mensaje.
- **Validación y limpieza:** largo máximo por campo, quita caracteres de control/invisibles y formato de WhatsApp, body JSON de máx. 8 KB.
- **CORS** restringido a la propia página y a `ALLOWED_ORIGINS`.
- **Helmet** para cabeceras seguras.

## Deploy gratis (Render)

1. Creá un **Web Service** en [render.com](https://render.com) apuntando a este repo.
2. Build: `npm install` · Start: `npm start`.
3. Cargá `TRUST_PROXY=1` (y `ALLOWED_ORIGINS` si hace falta) en Environment.

## Opcional: envío automático con WhatsApp Cloud API

Si en el futuro querés que el mensaje llegue solo, sin que el visitante toque "Enviar", el backend ya soporta la Cloud API de Meta. Completá `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID` y `WHATSAPP_TEMPLATE_NAME` en `.env` (ver comentarios en `.env.example`). Necesita una cuenta de WhatsApp Business Platform, un número emisor distinto del receptor y una plantilla aprobada. Si faltan credenciales o Meta falla, vuelve solo al modo wa.me.
