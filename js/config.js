/**
 * Configuración global de la aplicación Web (GitHub Pages -> Google Apps Script)
 */
window.APP_CONFIG = {
  // Pega aquí la URL "/exec" de tu implementación de Google Apps Script cuando la publiques.
  // Mientras esté vacía (""), la app permite probar toda la lógica en Modo Local (navegador)
  // o configurar la URL directamente desde el botón "Conexión" en la interfaz.
  API_URL: 'https://script.google.com/macros/s/AKfycbyJpbCAcC2vppHyV2HKLEYr8JpF-3c0fksyALKwcxCCK_x42F3XnNbOX2mdIBU42huaZw/exec',

  // Actividades sugeridas por defecto al crear un nuevo proyecto
  DEFAULT_ACTIVIDADES: [
    'Remates',
    'Mampostería interna',
    'Mampostería externa',
    'Pañete',
    'Cargue de piso',
    'Enchape'
  ],

  // Estados oficiales del sistema
  ESTADOS: ['Realizado', 'Pendiente', 'N/A'],

  // Parámetros de compresión automática de fotos antes de subir a Drive
  MAX_PHOTO_DIMENSION: 1280,
  PHOTO_JPEG_QUALITY: 0.78,
  MAX_PHOTOS_PER_REVIEW: 4,

  // Tiempo de agrupación (ms) para enviar varias calificaciones rápidas en un solo lote
  SYNC_DEBOUNCE_MS: 900
};
