/**
 * Datos reales del viaje, coordenadas exactas sobre el cuadro 4:3 y archivo fotográfico.
 */

export const JOURNEY_DATA = {
  meta: {
    route: "Bogotá · Ciudad de México · Los Ángeles · Tokio · Río"
  },

  stops: [
    {
      id: "bogota",
      number: 1,
      city: "Bogotá",
      country: "Colombia",
      dateRange: "15 feb 2024",
      lat: 4.71,
      lon: -74.07,
      u: 0.10,
      v: 0.50,
      arX: -0.40,
      arY: 0.00,
      photos: [
        {
          src: "./photos/bogota/fav.jpg",
          aspect: 1.776,
          caption: "",
          date: "15 feb 2024"
        },
        {
          src: "./photos/bogota/20240215_145907.jpg",
          aspect: 0.564,
          caption: "",
          date: "15 feb 2024"
        },
        {
          src: "./photos/bogota/20240215_170453.jpg",
          aspect: 1.776,
          caption: "",
          date: "15 feb 2024"
        }
      ]
    },
    {
      id: "mexico",
      number: 2,
      city: "Ciudad de México",
      country: "México",
      dateRange: "16 feb 2024",
      lat: 19.43,
      lon: -99.13,
      u: 0.26,
      v: 0.53,
      arX: -0.24,
      arY: -0.02,
      photos: [
        {
          src: "./photos/mexico/fav.jpg",
          aspect: 1.776,
          caption: "",
          date: "16 feb 2024"
        },
        {
          src: "./photos/mexico/20240216_123509.jpg",
          aspect: 1.778,
          caption: "",
          date: "16 feb 2024"
        },
        {
          src: "./photos/mexico/20240216_142108.mp4",
          aspect: 0.462,
          poster: "./photos/thumbs/mexico/20240216_142108.jpg",
          clip: "./photos/clips/20240216_142108.mp4",
          type: "video",
          caption: "",
          date: "16 feb 2024"
        }
      ]
    },
    {
      id: "hollywood",
      number: 3,
      city: "Los Ángeles",
      country: "Estados Unidos",
      dateRange: "18 feb 2024",
      lat: 34.09,
      lon: -118.32,
      u: 0.43,
      v: 0.47,
      arX: -0.07,
      arY: 0.02,
      photos: [
        {
          src: "./photos/hollywood/fav.jpg",
          aspect: 0.564,
          caption: "",
          date: "18 feb 2024"
        },
        {
          src: "./photos/hollywood/20240218_164154.jpg",
          aspect: 0.564,
          caption: "",
          date: "18 feb 2024"
        },
        {
          src: "./photos/hollywood/20240218_165436.jpg",
          aspect: 0.564,
          caption: "",
          date: "18 feb 2024"
        }
      ]
    },
    {
      id: "tokio",
      number: 4,
      city: "Tokio",
      country: "Japón",
      dateRange: "20 — 28 feb 2024",
      lat: 35.68,
      lon: 139.69,
      u: 0.62,
      v: 0.52,
      arX: 0.12,
      arY: -0.015,
      photos: [
        {
          src: "./photos/tokio/fav.jpg",
          aspect: 1.333,
          caption: "",
          date: "Feb 2024"
        },
        {
          src: "./photos/tokio/20240220_182843.jpg",
          aspect: 1.778,
          caption: "",
          date: "20 feb 2024"
        },
        {
          src: "./photos/tokio/20240228_155408.jpg",
          aspect: 1.776,
          caption: "",
          date: "28 feb 2024"
        },
        {
          src: "./photos/tokio/IMG_5759.jpg",
          aspect: 0.750,
          caption: "",
          date: "Feb 2024"
        },
        {
          src: "./photos/tokio/IMG_6063.jpg",
          aspect: 0.750,
          caption: "",
          date: "Feb 2024"
        }
      ]
    },
    {
      id: "rio",
      number: 5,
      city: "Río de Janeiro",
      country: "Brasil",
      dateRange: "3 mar 2024",
      lat: -22.91,
      lon: -43.17,
      u: 0.84,
      v: 0.53,
      arX: 0.34,
      arY: -0.02,
      photos: [
        {
          src: "./photos/rio/fav.jpg",
          aspect: 0.563,
          caption: "",
          date: "3 mar 2024"
        },
        {
          src: "./photos/rio/20240303_120220.jpg",
          aspect: 0.563,
          caption: "",
          date: "3 mar 2024"
        },
        {
          src: "./photos/rio/20240303_120246.mp4",
          aspect: 0.462,
          poster: "./photos/thumbs/rio/20240303_120246.jpg",
          clip: "./photos/clips/20240303_120246.mp4",
          type: "video",
          caption: "",
          date: "3 mar 2024"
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
      "Te hice este cuadro para que este viaje no quedara guardado solo en el teléfono, sino a la vista todos los días en la casa.",
      "Cada vez que acerques tu celular a la esquina del cuadro vas a poder volver a mirar nuestras fotos y recuerdos juntos, desde Bogotá y México hasta Tokio y Río.",
      "Gracias por todo lo que haces siempre por mí y por haber compartido este tremendo viaje conmigo. ¡Feliz Navidad!"
    ],
    signature: "Te quiero mucho",
    // Tu voz leyendo la carta: guarda el audio en web/audio/ y escribe aquí "./audio/dedicatoria.mp3"
    voice: ""
  }
};
