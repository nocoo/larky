import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const allowedHosts = process.env.VITE_ALLOWED_HOSTS
	? process.env.VITE_ALLOWED_HOSTS.split(',')
			.map((h) => h.trim())
			.filter(Boolean)
	: undefined

export default defineConfig({
	base: '/admin/',
	plugins: [tailwindcss(), react()],
	server: {
		host: '127.0.0.1',
		port: 7070,
		strictPort: true,
		allowedHosts,
		proxy: {
			'/api': {
				target: 'http://127.0.0.1:37070',
				changeOrigin: true,
			},
			'/healthz': {
				target: 'http://127.0.0.1:37070',
				changeOrigin: true,
			},
		},
	},
	build: {
		outDir: 'dist',
		emptyOutDir: true,
	},
})
