const puppeteer = require('puppeteer');
(async () => {
  const browser = await puppeteer.launch();
  const page = await browser.newPage();
  await page.goto('http://localhost:3005/');
  
  // evaluate sticky functionality
  const stickyStuck = await page.evaluate(() => {
    const stickyEl = document.querySelector('.sticky-gallery-sticky');
    const container = document.querySelector('.sticky-gallery-container');
    
    let containerRect = container.getBoundingClientRect();
    window.scrollTo(0, containerRect.top + window.scrollY + 100); // scroll 100px past top
    
    // Check if it's stuck
    let newStickyRect = stickyEl.getBoundingClientRect();
    return newStickyRect.top === 0;
  });
  console.log('Is sticky stuck?', stickyStuck);
  await browser.close();
})();
