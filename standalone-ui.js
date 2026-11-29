import { React, createRoot } from '/standalone-react.js'

const app = document.querySelector('#app')
const pageToken = document.querySelector('meta[name="galgame-token"]').content
const styleNonce = document.querySelector('script[src="/standalone-ui.js"]').nonce
let Page
try {
  window.__ModuleLoader__ = {
    load({ factory }) {
      Page = factory(() => React, { pageToken, styleNonce }).Page
    },
  }
  try {
    await import('/client.js')
  } finally {
    delete window.__ModuleLoader__
  }
  createRoot(app).render(React.createElement(Page))
} catch (error) {
  console.error(error)
  app.textContent = '游戏界面加载失败，请刷新网页重试。'
}
