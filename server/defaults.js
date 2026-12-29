// Порт DEFAULT_SETTINGS из apps-script/Code.gs: используется, если в БД ещё нет настроек.
const DEFAULT_SETTINGS = {
  prices: [
    {
      name: "Экспресс",
      duration: "30 минут",
      price: 2500,
      unit: "за человека",
      description: "Размяться и почувствовать скорость: быстрый выезд вдоль берега.",
      features: ["До 4 человек", "Жилеты и инструктаж", "Фото-пауза по пути"],
      featured: false
    },
    {
      name: "Стандарт",
      duration: "60 минут",
      price: 4500,
      unit: "за человека",
      description: "Закатный рейс или прогулка по воде с остановками — самый популярный формат.",
      features: ["До 4 человек", "Закат или дневной выезд", "Горячий чай в термосе", "Остановка для фото"],
      featured: true
    },
    {
      name: "Прайм",
      duration: "90 минут",
      price: 6500,
      unit: "за человека",
      description: "Выход к островам с высадкой и пикником — полноценное приключение.",
      features: ["До 4 человек", "Высадка на острове", "Пикник-бокс", "Горячий чай в термосе"],
      featured: false
    }
  ],
  timeSlots: [
    { value: "10:00", label: "10:00" },
    { value: "14:00", label: "14:00" },
    { value: "18:00", label: "18:00" }
  ],
  gallery: [
    { src: "img/katun-valley.jpg", alt: "Долина реки Катунь осенью", caption: "Катунь осенью" },
    { src: "img/boat-bow.jpg", alt: "Вид на Катунь с носа аэролодки", caption: "С носа лодки" },
    { src: "img/katun-river.jpg", alt: "Река Катунь среди осенних гор", caption: "Долина Катуни" },
    { src: "img/katun-rapids.jpg", alt: "Перекаты и пороги на Катуни", caption: "Перекаты" },
    { src: "img/katun-shore.jpg", alt: "Каменный берег Катуни", caption: "Каменный берег" },
    { src: "img/guest-lifevest.jpg", alt: "Гость в спасательном жилете на борту", caption: "Гость на борту" }
  ],
  reviews: [
    { name: "Аркадий", route: "Стандарт — 60 минут", text: "Было очень здорово!" },
    { name: "Анатолий Александрович", route: "Прайм — 90 минут", text: "Очень понравилось!" },
    { name: "Афанасий", route: "Рыбалка", text: "Рыбалка была шикарная!!!" }
  ]
};

const LIMITS = {
  prices: 12,
  slots: 24,
  gallery: 24,
  name: 60,
  duration: 40,
  unit: 30,
  description: 300,
  feature: 120,
  features: 12,
  alt: 160,
  caption: 80,
  url: 1000,
  label: 40,
  reviews: 50,
  reviewName: 60,
  reviewRoute: 60,
  reviewText: 500
};

module.exports = { DEFAULT_SETTINGS, LIMITS };
