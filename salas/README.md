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
