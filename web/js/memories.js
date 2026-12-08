/**
 * Datos del viaje, coordenadas exactas sobre el cuadro 4:3 y recuerdos reales.
 */

export const JOURNEY_DATA = {
  meta: {
    title: "Un viaje para volver siempre",
    subtitle: "Bogotá · México · Hollywood · Tokio · Río · 2024",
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
        "El punto de partida entre montañas andinas, neblina y nuestras primeras fotos juntos antes de cruzar el continente.",
      photos: [
        {
          src: "./photos/bogota/fav.jpg",
          caption: "Nuestro favorito en Bogotá para abrir la aventura.",
          date: "15 Feb 2024 · Bogotá"
        },
        {
          src: "./photos/bogota/20240215_145907.jpg",
          caption: "Recorriendo la ciudad en nuestra primera tarde.",
          date: "15 Feb 2024 · Bogotá"
        },
        {
          src: "./photos/bogota/20240215_170453.jpg",
          caption: "Atardecer andino antes de seguir rumbo al norte.",
          date: "15 Feb 2024 · Bogotá"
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
        "Bajo el sol de Teotihuacán y recorriendo la Ciudad de México antes de volar hacia California.",
      photos: [
        {
          src: "./photos/mexico/fav.jpg",
          caption: "Nuestra postal favorita frente a las pirámides.",
          date: "16 Feb 2024 · México"
        },
        {
          src: "./photos/mexico/20240216_123509.jpg",
          caption: "Caminando bajo el sol de Teotihuacán.",
          date: "16 Feb 2024 · México"
        },
        {
          src: "./photos/mexico/20240216_142108.mp4",
          type: "video",
          caption: "Video de recuerdo en nuestra visita a México.",
          date: "16 Feb 2024 · México"
        }
      ]
    },
    {
      id: "hollywood",
      number: 3,
      city: "Hollywood",
      country: "Estados Unidos",
      badge: "Parada 3 · California",
      u: 0.43,
      v: 0.47,
      arX: -0.07,
      arY: 0.02,
      summary:
        "Entre palmeras y atardeceres dorados en Los Ángeles, la última escala antes de cruzar el Pacífico.",
      photos: [
        {
          src: "./photos/hollywood/fav.jpg",
          caption: "Nuestra foto favorita en Hollywood.",
          date: "18 Feb 2024 · Los Ángeles"
        },
        {
          src: "./photos/hollywood/20240218_164154.jpg",
          caption: "Paseo de tarde por Los Ángeles.",
          date: "18 Feb 2024 · Los Ángeles"
        },
        {
          src: "./photos/hollywood/20240218_165436.jpg",
          caption: "Últimos momentos en California rumbo a Japón.",
          date: "18 Feb 2024 · Los Ángeles"
        }
      ]
    },
    {
      id: "tokio",
      number: 4,
      city: "Tokio",
      country: "Japón",
      badge: "Parada 4 · Japón",
      u: 0.62,
      v: 0.52,
      arX: 0.12,
      arY: -0.015,
      summary:
        "El corazón del viaje: Hello Kitty, Naruto, el acuario, traje de samurái, Hachiko y días inolvidables en Tokio.",
      photos: [
        {
          src: "./photos/tokio/fav.jpg",
          caption: "Nuestro recuerdo favorito en Japón.",
          date: "Feb 2024 · Tokio"
        },
        {
          src: "./photos/tokio/20240220_182843.jpg",
          caption: "Luces de la tarde en Tokio.",
          date: "20 Feb 2024 · Tokio"
        },
        {
          src: "./photos/tokio/20240228_155408.jpg",
          caption: "Explorando la ciudad juntos.",
          date: "28 Feb 2024 · Tokio"
        },
        {
          src: "./photos/tokio/IMG_5759.jpg",
          caption: "Momento especial de nuestra ruta por Japón.",
          date: "Feb 2024 · Tokio"
        },
        {
          src: "./photos/tokio/IMG_6063.jpg",
          caption: "Despidiendo nuestros días en Tokio.",
          date: "Feb 2024 · Tokio"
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
          src: "./photos/rio/fav.jpg",
          caption: "Nuestra postal favorita cerrando el viaje en Río.",
          date: "3 Mar 2024 · Río de Janeiro"
        },
        {
          src: "./photos/rio/20240303_120220.jpg",
          caption: "Disfrutando de la vista y el calor de Brasil.",
          date: "3 Mar 2024 · Río de Janeiro"
        },
        {
          src: "./photos/rio/20240303_120246.mp4",
          type: "video",
          caption: "Video del último capítulo de nuestra vuelta al mundo.",
          date: "3 Mar 2024 · Río de Janeiro"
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
    signature: "Con todo mi amor, tu hijo"
  }
};
