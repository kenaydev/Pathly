# Ruta eficiente

App web para repartidores: ordena las entregas por la ruta más rápida.

    npm start      # abre http://localhost:5173 (Node 20 o superior)
    npm test

No hay que instalar dependencias. Es estática, así que sirve cualquier alojamiento con HTTPS (necesario para usar la ubicación en el móvil).

| | Sin clave (OpenStreetMap) | Con clave de TomTom |
|---|---|---|
| Sentidos prohibidos | sí | sí |
| Cortes marcados a mano | sí | sí, hasta 10 |
| Tráfico y calles cortadas en directo | no | sí |
| Esquivar obras | no | sí, cuando hay alternativa |
| Paradas por ruta | 48 | 149 |

La clave se escribe en Ajustes y se guarda en el navegador. Al publicar la app, limita la clave a tu dominio en el panel de TomTom.
Los servidores públicos de OpenStreetMap son para pruebas y uso ligero, no para una flota.
Google Maps y Waze calculan su propio recorrido hasta la siguiente parada y no conocen los cortes marcados a mano.
