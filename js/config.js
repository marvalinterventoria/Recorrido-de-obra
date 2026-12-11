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
  MAX_PHOTO_DIMENSION: 1150,
  PHOTO_JPEG_QUALITY: 0.74,
  MAX_PHOTOS_PER_REVIEW: 20,

  // Tiempo de agrupación (ms) para enviar varias calificaciones rápidas en un solo lote
  SYNC_DEBOUNCE_MS: 900,

  // Plantillas de hallazgos frecuentes por actividad (1 toque para armar observación)
  HALLAZGOS_FRECUENTES: {
    'Remates': [
      'Filos y dilataciones incompletos',
      'Falta limpieza de obra',
      'Resane alrededor de cajas/puntos',
      'Falta sello o silicona en marco',
      'Detalle de pintura / acabado'
    ],
    'Mampostería interna': [
      'Muro desplomado',
      'Junta de mortero incompleta',
      'Dintel / alfajía pendiente',
      'Vano fuera de medida',
      'Fisura o bloque fracturado',
      'Falta anclaje / dovela'
    ],
    'Mampostería externa': [
      'Falta impermeabilización / hidrófugo',
      'Junta exterior abierta',
      'Desplome en fachada',
      'Alfajía / gotero pendiente',
      'pieza desportillada o manchada'
    ],
    'Pañete': [
      'Superficie con desplome / ondulación',
      'Fisura o mapeo por retracción',
      'Pañete hueco / sin adherencia',
      'Filos y escuadras en vanos',
      'Falta curado o resane de regatas'
    ],
    'Cargue de piso': [
      'Desnivel fuera de tolerancia',
      'Pendiente hacia sifón incorrecta',
      'Fisura o desprendimiento superficial',
      'Cota respecto a marco / umbral',
      'Falta limpieza de base'
    ],
    'Enchape': [
      'Pieza hueca (sonaja)',
      'Tropezón / desnivel entre piezas',
      'Boquilla incompleta o manchada',
      'Pieza desportillada / rayada',
      'Falta cantonera o remate de esquina',
      'Corte irregular en salida hidrosanitaria'
    ],
    '_default': [
      'Ejecución incompleta',
      'Fuera de plomo / nivel',
      'Falta remate y limpieza',
      'Material con daño superficial',
      'No cumple especificación técnica'
    ]
  }
};
