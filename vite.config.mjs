export default {
  base: './',
  publicDir: 'public',
  build: {
    rolldownOptions: { input: ['index.html', 'GUI/App/splash.html'] },
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2023',
  },
}
