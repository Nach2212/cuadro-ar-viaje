/**
 * Datos del viaje, coordenadas exactas sobre el cuadro 4:3 y recuerdos.
 *
 * CÓMO AGREGAR TUS FOTOS REALES:
 * 1. Guarda tus fotos en la carpeta correspondiente dentro de `web/photos/`
 *    (por ejemplo: `web/photos/bogota/01.jpg`, `web/photos/tokio/hachiko/01.jpg`).
 * 2. Actualiza los arreglos `photos` de cada parada con el nombre de tus archivos,
 *    la descripción (`caption`) y la fecha (`date`).
 * 3. Si una foto aún no existe en disco, la app mostrará automáticamente una postal
 *    ilustrada elegante de respaldo para que nada se vea roto.
 */

export const JOURNEY_DATA = {
  meta: {
    title: "Un viaje para volver siempre",
    subtitle: "Bogotá · México · Hollywood · Tokio · Río",
    welcomeMessage:
      "Acerca la cámara al cuadro para despertar los recuerdos de nuestro viaje, o explóralos directamente desde aquí."
  },

  stops: [
    {
      id: "bogota",
      number: 1,
      city: "Bogotá",
      country: "Colombia",
      badge: "Parada 1 · Inicio",
      u: 0.10,
      v: 0.50,
      arX: -0.40,
      arY: 0.00,
      summary:
        "El punto de partida entre montañas andinas, neblina y las primeras fotos antes de cruzar el continente.",
      photos: [
        {
          src: "./photos/bogota/01.jpg",
          caption: "Subiendo a Monserrate entre la neblina de la mañana.",
          date: "Día 1 · Bogotá"
        },
        {
          src: "./photos/bogota/02.jpg",
          caption: "Caminando por las calles de La Candelaria.",
          date: "Día 2 · Bogotá"
        }
      ]
    },
    {
      id: "mexico",
      number: 2,
      city: "Ciudad de México",
      country: "México",
      badge: "Parada 2 · Pirámides",
      u: 0.26,
      v: 0.53,
      arX: -0.24,
      arY: -0.02,
      summary:
        "Bajo el sol de Teotihuacán y recorriendo la Ciudad de México antes de volar hacia el norte.",
      photos: [
        {
          src: "./photos/mexico/01.jpg",
          caption: "Frente a las pirámides de Teotihuacán.",
          date: "Ciudad de México"
        },
        {
          src: "./photos/mexico/02.jpg",
          caption: "Tarde de paseo y comida deliciosa en CDMX.",
          date: "Ciudad de México"
        }
      ]
    },
    {
      id: "hollywood",
      number: 3,
      city: "Hollywood",
      country: "Estados Unidos",
      badge: "Parada 3 · Escala",
      u: 0.43,
      v: 0.47,
      arX: -0.07,
      arY: 0.02,
      summary:
        "Entre palmeras y atardeceres dorados en California, la última escala antes de cruzar el Pacífico.",
      photos: [
        {
          src: "./photos/hollywood/01.jpg",
          caption: "Palmeras y sol dorado en Hollywood.",
          date: "Los Ángeles, EE.UU."
        },
        {
          src: "./photos/hollywood/02.jpg",
          caption: "Recorriendo el Paseo de la Fama antes del vuelo a Japón.",
          date: "Los Ángeles, EE.UU."
        }
      ]
    },
    {
      id: "tokio",
      number: 4,
      city: "Tokio",
      country: "Japón",
      badge: "Parada 4 · Japón en Otoño",
      u: 0.62,
      v: 0.52,
      arX: 0.12,
      arY: -0.015,
      summary:
        "El corazón del viaje: hojas de otoño, templos, acuarios, parques temáticos y momentos inolvidables.",
      subChapters: [
        {
          id: "hello-kitty",
          label: "Casa de Hello Kitty",
          title: "Casa de Hello Kitty",
          photos: [
            {
              src: "./photos/tokio/hello-kitty/01.jpg",
              caption: "Visitando el mundo mágico de Hello Kitty en Tokio.",
              date: "Tokio · Sanrio"
            },
            {
              src: "./photos/tokio/hello-kitty/02.jpg",
              caption: "Detalles adorables en cada rincón.",
              date: "Tokio · Sanrio"
            }
          ]
        },
        {
          id: "naruto",
          label: "Parque de Naruto",
          title: "Parque de Naruto",
          photos: [
            {
              src: "./photos/tokio/naruto/01.jpg",
              caption: "Aventuras en el parque temático de Naruto.",
              date: "Tokio · Naruto"
            },
            {
              src: "./photos/tokio/naruto/02.jpg",
              caption: "Recuerdo frente a las esculturas de la aldea.",
              date: "Tokio · Naruto"
            }
          ]
        },
        {
          id: "acuario",
          label: "Acuario",
          title: "Acuario de Tokio",
          photos: [
            {
              src: "./photos/tokio/acuario/01.jpg",
              caption: "Luces azules y medusas flotando en el acuario.",
              date: "Tokio · Acuario"
            },
            {
              src: "./photos/tokio/acuario/02.jpg",
              caption: "Un respiro tranquilo bajo el agua.",
              date: "Tokio · Acuario"
            }
          ]
        },
        {
          id: "samurai",
          label: "Samurái",
          title: "Experiencia Samurái",
          photos: [
            {
              src: "./photos/tokio/samurai/01.jpg",
              caption: "Listos con la armadura tradicional de samurái.",
              date: "Tokio · Samurái"
            },
            {
              src: "./photos/tokio/samurai/02.jpg",
              caption: "Posando para la foto oficial del viaje.",
              date: "Tokio · Samurái"
            }
          ]
        },
        {
          id: "hachiko",
          label: "Hachiko",
          title: "Estatua de Hachiko",
          photos: [
            {
              src: "./photos/tokio/hachiko/01.jpg",
              caption: "En Shibuya saludando al fiel Hachiko.",
              date: "Tokio · Shibuya"
            },
            {
              src: "./photos/tokio/hachiko/02.jpg",
              caption: "Atardecer en el cruce más famoso del mundo.",
              date: "Tokio · Shibuya"
            }
          ]
        }
      ]
    },
    {
      id: "rio",
      number: 5,
      city: "Río de Janeiro",
      country: "Brasil",
      badge: "Parada 5 · Cierre",
      u: 0.84,
      v: 0.53,
      arX: 0.34,
      arY: -0.02,
      summary:
        "El broche de oro frente a la bahía, el Pan de Azúcar y el Cristo Redentor para despedir la vuelta al mundo.",
      photos: [
        {
          src: "./photos/rio/01.jpg",
          caption: "Vistas de la bahía y el Pan de Azúcar en Río.",
          date: "Río de Janeiro, Brasil"
        },
        {
          src: "./photos/rio/02.jpg",
          caption: "Cerrando el viaje con la energía de Brasil.",
          date: "Río de Janeiro, Brasil"
        }
      ]
    }
  ],

  christmasLetter: {
    id: "navidad",
    u: 0.86,
    v: 0.29,
    arX: 0.36,
    arY: 0.16,
    hanko: "愛",
    title: "Feliz Navidad, Mamá",
    paragraphs: [
      "Quise regalarte este cuadro porque hay viajes que no caben en un álbum cerrado: merecen estar colgados todos los días en la pared.",
      "Cada vez que acerques tu teléfono a la esquina del cuadro, vas a poder volver a recorrer nuestras paradas juntos, desde Bogotá hasta Río, pasando por esos días mágicos en Tokio.",
      "Gracias por ser mi mejor compañera de aventuras. ¡Feliz Navidad!"
    ],
    signature: "Con todo mi amor, tu hijo",
    // Opcional: guarda un archivo MP3 en `web/audio/dedicatoria.mp3` para activar el reproductor de nota de voz
    voiceNoteSrc: "./audio/dedicatoria.mp3"
  }
};
