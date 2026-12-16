const items = [
  ['pendant', 'Openwork pendant', 'Gold openwork pendant with a faceted teal gemstone'],
  ['pip', 'Pip the courier', 'Red panda carrying a letter and a green satchel'],
  ['jade', 'Jade tea set', 'Glazed teal teapot and matching cup'],
]
let index = 0
document.querySelectorAll('.controls button').forEach((button, i) => {
  button.onclick = () => {
    index = (index + (i ? 1 : -1) + items.length) % items.length
    const [file, title, alt] = items[index]
    const image = document.querySelector('#render')
    image.alt = alt
    image.src = file + '.webp'
    document.querySelector('#caption').textContent = title
    document.querySelector('#count').textContent = '0' + (index + 1) + ' / 03'
  }
})
const copy = document.querySelector('#copy')
if (navigator.clipboard) {
  copy.hidden = false
  copy.onclick = async () => {
    const code = document.querySelector('code')
    try {
      await navigator.clipboard.writeText(code.textContent)
      copy.textContent = 'Copied'
    } catch {
      window.getSelection().selectAllChildren(code)
      copy.textContent = 'Selected'
    }
    setTimeout(() => (copy.textContent = 'Copy'), 2000)
  }
}

const cases = document.querySelectorAll('.cases button')
for (const choice of cases) {
  choice.onclick = () => {
    for (const button of cases) {
      const active = button === choice
      button.setAttribute('aria-pressed', String(active))
      const panel = document.getElementById(button.getAttribute('aria-controls'))
      panel.hidden = !active
      if (!active) panel.querySelector('video')?.pause()
    }
  }
}
