/**
 * Windows shows the `title` of an element in a small window of its own, and that window can not be
 * hidden from screen shares. So while `isOn` says so, elements under the mouse have no title. They
 * get it back when the mouse leaves them.
 */
export function hideTips(page: Document, isOn: () => boolean) {
  let hidden: { element: Element; title: string }[] = [];

  function giveBack() {
    hidden.forEach(({ element, title }) => {
      // Not when it got a new one in the meantime
      if (element.getAttribute('title') === '') element.setAttribute('title', title);
    });
    hidden = [];
  }

  page.addEventListener(
    'mouseover',
    event => {
      giveBack();
      if (!isOn()) return;
      let element = event.target as Element | null;
      while (element) {
        const title = element.getAttribute('title');
        if (title) {
          hidden.push({ element, title });
          element.setAttribute('title', '');
        }
        element = element.parentElement;
      }
    },
    true,
  );
  page.documentElement.addEventListener('mouseleave', giveBack);
}
