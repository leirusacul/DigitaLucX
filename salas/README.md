# Peli y Mate

Ver videos juntos: YouTube sincronizado + transmisión de pantalla (WebRTC) + chat.

    npm install && npm start      # http://localhost:3000

- `/nueva` crea una sala; compartes el link `/sala/<código>`.
- YouTube: play/pausa/seek se replican a todos, y se corrige la deriva cada 5 s.
- Pantalla: quien tenga la cuenta (Netflix, Disney+, etc.) transmite una pestaña (marcando "compartir audio") y los demás la ven.
- Requiere HTTPS en producción (getDisplayMedia/WebRTC) y un proceso Node con WebSocket en `/ws`.
- Sin servidor TURN, algunas redes muy restrictivas pueden no conectar la transmisión.

## Errores
Los errores usan los códigos de error del registro de protocolos de DigitaLucX (protocols.digitalucx.com); la app solo toma prestados los códigos y no implementa el protocolo. 432 sala inexistente, 422 clave incorrecta, 409 entrada rechazada o transmisión en curso, 430 sala llena, 433 demasiados intentos, 405 acción no permitida en la sala de espera, 418 compartir pantalla desde el celular, 435 video de YouTube que no se puede reproducir y 500 error interno.

## TURN (llamadas desde redes difíciles)
Por defecto solo usa STUN. Para sumar un servidor TURN, definí estas variables de entorno en el hosting: `TURN_URLS` (separadas por coma, ej. `turn:turn.ejemplo.com:3478,turns:turn.ejemplo.com:5349`) y, o bien `TURN_USERNAME` + `TURN_CREDENTIAL`, o bien `TURN_SECRET` (coturn con `use-auth-secret`).

## Co-dueños y expulsiones
El dueño puede nombrar co-dueño (👑) o expulsar (✖) desde la lista "En la sala". Un co-dueño puede aceptar gente, silenciar a todos y expulsar, y conserva el rol si recarga.

## Más funciones
- **Cola de videos de YouTube** (➕ Cola): cualquiera suma, pasa solo al siguiente; el dueño o quien lo sumó puede sacarlo.
- **Cuenta regresiva** (⏱) y **¿Listos?** (✋): cuando todos responden arranca la cuenta y quien la inició da play.
- **Reacciones** con emoji flotante y aviso con sonido de mensajes nuevos si estás en modo cine, pantalla completa o en otra pestaña.
- **App instalable (PWA)** y pantalla completa horizontal en el celular.
- Huevo de pascua: cinco toques al logo de la portada.

## Iconos
Todos los iconos son de [Bootstrap Icons](https://icons.getbootstrap.com/) (MIT), incluidos en `public/vendor/bootstrap-icons` para no depender de un CDN. Las claves tienen un ojito para mostrarlas u ocultarlas.

## Permiso para transmitir
Solo el dueño y los co-dueños pueden transmitir pantalla. Para el resto, el dueño habilita o quita el permiso miembro por miembro con el botón de pantalla en la lista "En la sala"; si se lo quita mientras transmite, la transmisión se corta. El permiso se conserva si la persona recarga.

## Cuando se va el dueño
Al tocar "Salir", el dueño elige entre irse solo o cerrar la sala para todos. Si se va y hay más gente (y no queda otro dueño), tiene que elegir a quién deja a cargo, que pasa a ser dueño. Si cierra la sala, todos reciben el aviso y la sala deja de existir.
