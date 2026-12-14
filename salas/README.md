# Tu Cine en Casa

Ver videos juntos: YouTube sincronizado + transmisión de pantalla (WebRTC) + chat.

    npm install && npm start      # http://localhost:3000

- `/nueva` crea una sala; compartes el link `/sala/<código>`.
- YouTube: play/pausa/seek se replican a todos, y se corrige la deriva cada 5 s.
- Pantalla: quien tenga la cuenta (Netflix, Disney+, etc.) transmite una pestaña (marcando "compartir audio") y los demás la ven.
- Requiere HTTPS en producción (getDisplayMedia/WebRTC) y un proceso Node con WebSocket en `/ws`.
- Sin servidor TURN, algunas redes muy restrictivas pueden no conectar la transmisión.
