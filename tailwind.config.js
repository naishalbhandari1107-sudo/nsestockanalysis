/** @type {import('tailwindcss').Config} */
module.exports = {
  content: [
    "./templates/**/*.html",
    "./static/**/*.js",
  ],
  theme: {
    extend: {
      colors: {
        primary: '#00D09C',
        'primary-dark': '#00b88a',
        secondary: '#5076EE',
        'bg-main': '#ffffff',
        'bg-alt': '#f8fafc',
      },
      fontFamily: {
        sans: ['Inter', 'sans-serif'],
      },
      boxShadow: {
        'soft': '0 8px 30px rgba(0,0,0,0.04)',
        'premium': '0 20px 50px rgba(0,0,0,0.05)',
      }
    },
  },
  plugins: [],
}
