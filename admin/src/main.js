import 'vuetify/styles'
import '@fontsource/roboto/cyrillic-400.css'
import '@fontsource/roboto/cyrillic-500.css'
import '@fontsource/roboto/cyrillic-700.css'
import '@fontsource/roboto/latin-400.css'
import '@fontsource/roboto/latin-500.css'
import '@fontsource/roboto/latin-700.css'
import { createApp } from 'vue'
import { createVuetify } from 'vuetify'
import { md3 } from 'vuetify/blueprints'
import { aliases, mdi } from 'vuetify/iconsets/mdi-svg'
import { ru } from 'vuetify/locale'
import { colors } from '../../shared/brand.js'
import App from './App.vue'
import './admin.css'

const vuetify = createVuetify({
  blueprint: md3,
  icons: { defaultSet: 'mdi', aliases, sets: { mdi } },
  locale: { locale: 'ru', messages: { ru } },
  theme: {
    defaultTheme: 'wash',
    themes: { wash: { dark: false, colors } },
  },
  defaults: {
    VBtn: { rounded: 'pill', elevation: 0 },
    VTextField: { variant: 'outlined', color: 'primary' },
    VTextarea: { variant: 'outlined', color: 'primary' },
    VSelect: { variant: 'outlined', color: 'primary' },
  },
})

createApp(App).use(vuetify).mount('#app')
