import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  // Su GitHub Pages il sito è servito da https://<utente>.github.io/Trakker/, non dalla radice.
  base: process.env.GITHUB_ACTIONS ? '/Trakker/' : '/',
  plugins: [react()],
})
