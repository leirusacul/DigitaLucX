# Peli y Mate

Ver videos juntos: YouTube sincronizado + transmisión de pantalla (WebRTC) + chat.

    npm install && npm start      # http://localhost:3000

- `/nueva` crea una sala; compartes el link `/sala/<código>`.
- YouTube: play/pausa/seek se replican a todos, y se corrige la deriva cada 5 s.
- Pantalla: quien tenga la cuenta (Netflix, Disney+, etc.) transmite una pestaña (marcando "compartir audio") y los demás la ven.
- Requiere HTTPS en producción (getDisplayMedia/WebRTC) y un proceso Node con WebSocket en `/ws`.
- Sin servidor TURN, algunas redes muy restrictivas pueden no conectar la transmisión.

## Errores (HTMPCP/5.3)
Los errores usan los códigos del registro de protocolos de DigitaLucX (protocols.digitalucx.com): 432 sala inexistente, 422 clave incorrecta, 409 entrada rechazada o transmisión en curso, 430 sala llena, 433 demasiados intentos, 405 acción no permitida en la sala de espera, 418 compartir pantalla desde el celular, 435 video de YouTube que no se puede reproducir y 500 error interno. Las respuestas de `/api` llevan las cabeceras `X-Mate-Protocol` y `X-Mate-State`.
