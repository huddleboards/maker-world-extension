// Attribute marking the elements this extension adds; its value is the design ID they describe
const PANEL_ATTRIBUTE = 'data-mw-assistant-id';

// Works out which kind of page a URL path points at. The language prefix is optional and MakerWorld
// supports many of them ("en", "de", "zh-tw", ...). Model paths may end in a slug: /en/models/123-name
// Sorting or filtering the designs of a maker turns the "@" in the URL into "%40".
function parsePage(pathname) {
  const match = pathname.match(/^(?:\/([a-z]{2}(?:-[a-z]{2,4})?))?\/(?:(?:@|%40)([^/]+)|models\/(\d+))/i);
  if (!match) {
    return null;
  }

  const lang = match[1] || 'en';
  return match[2]
    ? { type: 'maker', lang, handle: decodeURIComponent(match[2]) }
    : { type: 'model', lang, modelId: Number(match[3]) };
}

// Calculates the reward points based on download and print counts
function calculatePoints(downloadCount, printCount) {
  const totalDownloads = downloadCount + printCount * 2;
  let points = 0;

  if (totalDownloads <= 50) {
    points += Math.floor(totalDownloads / 10) * 15;
  } else if (totalDownloads <= 500) {
    points += 5 * 15 + Math.floor((totalDownloads - 50) / 25) * 12;
  } else if (totalDownloads <= 1000) {
    points += 5 * 15 + 18 * 12 + Math.floor((totalDownloads - 500) / 50) * 20;
  } else {
    points += 5 * 15 + 18 * 12 + 10 * 20 + Math.floor((totalDownloads - 1000) / 100) * 30;
  }

  return points;
}

// Function to calculate and return the print profile score for the current user
function calculatePrintProfileScore(design) {
  let totalPoints = 0;

  (design.instances || []).forEach((instance) => {
    const averageRating = instance.ratingScoreTotal / instance.ratingCount;

    if (instance.instanceCreator.uid === design.designCreator.uid && averageRating >= 4) {
      let instancePoints = 0;
      const downloadsEquivalent = instance.downloadCount + instance.printCount * 2;

      if (downloadsEquivalent <= 50) {
        instancePoints += Math.floor(downloadsEquivalent / 10) * 3;
      } else if (downloadsEquivalent <= 500) {
        instancePoints += 5 * 3 + Math.floor((downloadsEquivalent - 50) / 25) * 3;
      } else if (downloadsEquivalent <= 1000) {
        instancePoints += 5 * 3 + 18 * 3 + Math.floor((downloadsEquivalent - 500) / 50) * 5;
      } else {
        instancePoints += 5 * 3 + 18 * 3 + 10 * 5 + Math.floor((downloadsEquivalent - 1000) / 100) * 8;
      }

      totalPoints += instancePoints;
    }
  });

  return totalPoints;
}

const svgCache = new Map();

// Loads the content of an SVG file, fetching each file only once
function loadSvg(svgFilePath) {
  if (!svgCache.has(svgFilePath)) {
    const svgContent = fetch(chrome.runtime.getURL(svgFilePath)).then((response) => {
      if (!response.ok) {
        throw new Error(`Network response was not ok, status: ${response.status}`);
      }
      return response.text();
    });
    svgCache.set(svgFilePath, svgContent);
  }
  return svgCache.get(svgFilePath);
}

// Function to create an SVG element from SVG content in a file
function createSvgElementFromFile(svgFilePath, iconClasses, tooltipText, callback) {
  loadSvg(svgFilePath)
    .then((svgContent) => {
      const svgElement = new DOMParser().parseFromString(svgContent, 'image/svg+xml').documentElement;
      svgElement.setAttribute('class', iconClasses);
      svgElement.setAttribute('width', '16');
      svgElement.setAttribute('height', '16');

      const titleElement = document.createElementNS('http://www.w3.org/2000/svg', 'title');
      titleElement.textContent = tooltipText;
      svgElement.insertBefore(titleElement, svgElement.firstChild);

      callback(svgElement);
    })
    .catch((error) => console.error('Error fetching SVG:', error));
}

// Creates a styled element with the provided svg path and value
function createStyledElementWithIcon(svgFilePath, iconClasses, title, value, suffix = '') {
  const container = document.createElement('div');
  container.style.display = 'flex';
  container.style.alignItems = 'center';
  container.style.color = '#898989';
  container.style.fontSize = '12px';
  container.style.marginBottom = '4px';

  createSvgElementFromFile(svgFilePath, iconClasses, title, (svgElement) => {
    container.insertBefore(svgElement, container.firstChild);
    svgElement.style.marginRight = '4px';
  });

  const valueSpan = document.createElement('span');
  valueSpan.textContent = `${value}${suffix ? ' ' + suffix : ''}`;
  container.appendChild(valueSpan);

  return container;
}

function createButtonElementWithIcon(svgFilePath, buttonText, onClickCallback) {
  const button = document.createElement('button');
  button.style.display = 'inline-flex';
  button.style.alignItems = 'center';
  button.style.border = 'none';
  button.style.background = 'none';
  button.style.padding = '0';
  button.style.paddingBottom = '4px';
  button.style.cursor = 'pointer';
  button.style.color = '#898989';
  button.style.fontSize = '12px';
  button.style.height = '16px';

  createSvgElementFromFile(svgFilePath, '', '', (svgElement) => {
    svgElement.style.marginRight = '4px';
    button.insertBefore(svgElement, button.firstChild);
  });

  const textNode = document.createTextNode(buttonText);
  button.appendChild(textNode);

  button.type = 'button';
  button.onclick = (event) => {
    // Keep the click from also triggering the site's own card handlers
    event.preventDefault();
    event.stopPropagation();
    onClickCallback();
  };

  return button;
}

// Calculates the reward points of a design and their approximate gift card value
function calculateRewards(design, region) {
  const { points, rate } = getConversionRate(region);
  const downloadPoints = calculatePoints(design.downloadCount, design.printCount);
  const printProfilePoints = calculatePrintProfileScore(design);

  return {
    downloadPoints,
    printProfilePoints,
    dollarValue: (((downloadPoints + printProfilePoints) / points) * rate).toFixed(2),
    totalDownloads: design.downloadCount + design.printCount * 2,
  };
}

// Requests the 3MF of the design's default print profile and passes its details to the callback
async function fetchDefaultInstanceFile(design, callback) {
  try {
    const defaultInstance = (design.instances || []).find((instance) => instance.isDefault);
    const instanceId = design.defaultInstanceId || defaultInstance?.id;
    if (!instanceId) {
      throw new Error('Default instance ID not found');
    }

    const response = await fetch(
      `${window.location.origin}/api/v1/design-service/instance/${instanceId}/f3mf?type=download`
    );
    const data = await response.json();
    if (!response.ok || !data.url) {
      throw new Error(`No download URL returned, status: ${response.status}`);
    }

    callback(data);
  } catch (error) {
    // MakerWorld can refuse direct requests (signed out, verification needed), so fall back to the model page
    console.error('Error fetching instance details:', error);
    window.location.href = `${window.location.origin}/${currentPage?.lang || 'en'}/models/${design.id}`;
  }
}

function createProgressElements(totalDownloads) {
  const progressBarContainer = document.createElement('div');
  progressBarContainer.style.width = '100%';
  progressBarContainer.style.backgroundColor = '#e0e0e0';
  progressBarContainer.style.borderRadius = '8px';
  progressBarContainer.style.height = '10px';

  const progressBar = document.createElement('div');
  progressBar.style.height = '10px';
  progressBar.style.backgroundColor = '#4CAF50';
  progressBar.style.borderRadius = '8px';
  progressBar.style.width = '0%';
  progressBarContainer.appendChild(progressBar);

  const downloadsRemaining = document.createElement('span');
  downloadsRemaining.style.fontSize = '12px';
  downloadsRemaining.style.color = '#898989';
  downloadsRemaining.style.paddingLeft = '8px';

  updateProgressBar(progressBar, totalDownloads, downloadsRemaining);

  return [progressBarContainer, downloadsRemaining];
}

// Creates the panel with additional information shown on a design card
function createCardPanel(design, region) {
  const { downloadPoints, printProfilePoints, dollarValue, totalDownloads } = calculateRewards(design, region);

  const gridContainer = document.createElement('div');
  gridContainer.setAttribute(PANEL_ATTRIBUTE, design.id);
  gridContainer.style.display = 'grid';
  gridContainer.style.gridTemplateColumns = '1fr 1fr';
  gridContainer.style.margin = '8px 12px';
  gridContainer.style.gap = '8px';

  const openButton = createButtonElementWithIcon('icons/open.svg', 'Open', () => {
    fetchDefaultInstanceFile(design, (data) => {
      window.location.href = `bambustudio://open?file=${encodeURIComponent(data.url)}&name=${encodeURIComponent(
        data.name
      )}`;
    });
  });
  openButton.style.gridArea = '1 / 1 / 2 / 2';
  gridContainer.appendChild(openButton);

  const downloadButton = createButtonElementWithIcon('icons/download.svg', 'Download', () => {
    fetchDefaultInstanceFile(design, (data) => {
      window.location.href = data.url;
    });
  });
  downloadButton.style.gridArea = '1 / 2 / 2 / 3';
  downloadButton.style.justifySelf = 'end';
  gridContainer.appendChild(downloadButton);

  const monetaryValueElement = createStyledElementWithIcon(
    'icons/money.svg',
    'fa-money-class',
    'Monetary Value',
    `${dollarValue}`
  );
  monetaryValueElement.style.justifySelf = 'start';
  gridContainer.appendChild(monetaryValueElement);

  if (design.hotScore && design.hotScore > 0) {
    const hotScoreElement = createStyledElementWithIcon(
      'icons/hot.svg',
      'fa-hot-class',
      'Hot Score',
      design.hotScore,
      'score'
    );
    hotScoreElement.style.justifySelf = 'end';
    gridContainer.appendChild(hotScoreElement);
  } else {
    gridContainer.appendChild(document.createElement('div'));
  }

  const downloadRewardsElement = createStyledElementWithIcon(
    'icons/download.svg',
    'fa-download-class',
    'Download Rewards',
    downloadPoints,
    'points'
  );
  downloadRewardsElement.style.justifySelf = 'start';

  const printProfileRewardsElement = createStyledElementWithIcon(
    'icons/print.svg',
    'fa-download-class',
    'Profile Rewards',
    printProfilePoints,
    'points'
  );
  printProfileRewardsElement.style.justifySelf = 'end';

  gridContainer.append(downloadRewardsElement, printProfileRewardsElement, ...createProgressElements(totalDownloads));

  if (design.contest && design.contest.contestName) {
    const contestElement = createStyledElementWithIcon(
      'icons/contest.svg',
      'fa-contest-class',
      'Contest',
      design.contest.contestName
    );
    contestElement.style.gridColumn = '1 / -1';
    gridContainer.appendChild(contestElement);
  }

  return gridContainer;
}

// Creates the panel with additional information shown on a model page
function createModelPanel(design, region) {
  const { downloadPoints, printProfilePoints, dollarValue, totalDownloads } = calculateRewards(design, region);

  const panel = document.createElement('div');
  panel.setAttribute(PANEL_ATTRIBUTE, design.id);
  panel.style.padding = '12px 24px';

  const rewardsContainer = document.createElement('div');
  rewardsContainer.style.display = 'flex';
  rewardsContainer.style.justifyContent = 'space-between';
  rewardsContainer.style.alignItems = 'center';
  rewardsContainer.style.marginBottom = '8px';
  rewardsContainer.append(
    createStyledElementWithIcon(
      'icons/download.svg',
      'fa-download-class',
      'Download Rewards',
      downloadPoints,
      'points'
    ),
    createStyledElementWithIcon(
      'icons/print.svg',
      'fa-print-class',
      'Print Profile Rewards',
      printProfilePoints,
      'points'
    ),
    createStyledElementWithIcon('icons/money.svg', 'fa-money-class', 'Monetary Value', `${dollarValue}`)
  );
  panel.appendChild(rewardsContainer);

  if (design.contest && design.contest.contestName) {
    panel.appendChild(
      createStyledElementWithIcon('icons/contest.svg', 'fa-contest-class', 'Contest', design.contest.contestName)
    );
  }

  panel.append(...createProgressElements(totalDownloads));

  return panel;
}

function updateProgressBar(progressBar, totalDownloads, downloadsRemaining) {
  let nextMilestone, milestoneGap, previousMilestone;

  if (totalDownloads <= 50) {
    nextMilestone = Math.ceil(totalDownloads / 10) * 10;
    previousMilestone = Math.floor(totalDownloads / 10) * 10;
    milestoneGap = 10;
  } else if (totalDownloads <= 500) {
    nextMilestone = Math.ceil((totalDownloads - 50) / 25) * 25 + 50;
    previousMilestone = Math.floor((totalDownloads - 50) / 25) * 25 + 50;
    milestoneGap = 25;
  } else if (totalDownloads <= 1000) {
    nextMilestone = Math.ceil((totalDownloads - 500) / 50) * 50 + 500;
    previousMilestone = Math.floor((totalDownloads - 500) / 50) * 50 + 500;
    milestoneGap = 50;
  } else {
    nextMilestone = Math.ceil((totalDownloads - 1000) / 100) * 100 + 1000;
    previousMilestone = Math.floor((totalDownloads - 1000) / 100) * 100 + 1000;
    milestoneGap = 100;
  }

  // Calculate progress percentage
  let progressPercentage;
  if (totalDownloads === previousMilestone) {
    progressPercentage = 0; // At the start of a new milestone
  } else {
    progressPercentage = ((totalDownloads - previousMilestone) / milestoneGap) * 100;
  }

  // Ensure the progress bar is never completely empty (for visual feedback)
  progressBar.style.width = `${Math.max(progressPercentage, 1)}%`;

  // Update the downloads remaining text
  if (downloadsRemaining) {
    const remaining = nextMilestone - totalDownloads;
    if (remaining === 0) {
      downloadsRemaining.textContent = 'Milestone reached!';
    } else {
      downloadsRemaining.textContent = `${remaining} more to go`;
    }
  }
}
async function getStoredRegion() {
  return new Promise((resolve) => {
    chrome.storage.local.get('selectedRegion', (data) => {
      const region = data.selectedRegion || 'Global';
      resolve(region);
    });
  });
}

function getConversionRate(region) {
  const rates = {
    US: { points: 490, rate: 40, symbol: '$' },
    EU: { points: 524, rate: 40, symbol: '€' },
    UK: { points: 535, rate: 35, symbol: '£' },
    CA: { points: 504, rate: 55, symbol: 'C$' },
    AU: { points: 511, rate: 65, symbol: 'A$' },
    JP: { points: 502, rate: 5300, symbol: '¥' },
    Global: { points: 490, rate: 40, symbol: '$' },
  };

  return rates[region] || rates['Global'];
}

async function fetchJson(path) {
  const response = await fetch(`${window.location.origin}${path}`);
  if (!response.ok) {
    throw new Error(`Error fetching ${path}: ${response.status}`);
  }
  return response.json();
}

// Returns the data MakerWorld embeds in its pages
function readPageProps(doc) {
  const scriptTag = doc.getElementById('__NEXT_DATA__');
  return JSON.parse(scriptTag?.textContent || '{}').props?.pageProps || {};
}

// Returns the page data for which isMatch is true. The current document only has the data of the page that
// was opened first, so after navigating within the site the page has to be fetched.
async function getPageProps(path, isMatch) {
  const loadedProps = readPageProps(document);
  if (isMatch(loadedProps)) {
    return loadedProps;
  }

  const response = await fetch(`${window.location.origin}${path}`);
  if (!response.ok) {
    throw new Error(`Error fetching page data: ${response.status}`);
  }

  const fetchedProps = readPageProps(new DOMParser().parseFromString(await response.text(), 'text/html'));
  if (!isMatch(fetchedProps)) {
    throw new Error(`Page data not found for ${path}`);
  }
  return fetchedProps;
}

// Reads a paged list, passing each page of results to onHits. Stops early when onHits returns false.
async function fetchAllPages(path, onHits) {
  const limit = 20;
  let offset = 0;
  let total = 0;

  do {
    const data = await fetchJson(`${path}&limit=${limit}&offset=${offset}`);
    const hits = data.hits || [];
    if (hits.length === 0 || onHits(hits) === false) {
      return;
    }
    total = data.total;
    offset += hits.length;
  } while (offset < total);
}

// Adds the hot score, which MakerWorld only returns in the visitor's own list of liked designs
async function addHotScores(page) {
  const missing = new Set([...page.designs.values()].filter((design) => design.hasLike).map((design) => design.id));
  if (missing.size === 0) {
    return;
  }

  const query = `handle=@${encodeURIComponent(page.handle)}&lang=${page.lang}`;
  await fetchAllPages(`/api/v1/design-service/my/design/like?${query}`, (hits) => {
    hits.forEach((like) => {
      const design = page.designs.get(like.id);
      if (design && missing.delete(like.id) && like.hotScore > 0) {
        design.hotScore = like.hotScore;
        // Drop the panels already shown for this design so they are rebuilt with the score
        document.querySelectorAll(`[${PANEL_ATTRIBUTE}="${design.id}"]`).forEach((panel) => panel.remove());
      }
    });
    renderPage();
    return page === currentPage && missing.size > 0;
  });
}

async function loadMakerPage(page) {
  const { userInfo } = await getPageProps(
    `/${page.lang}/@${encodeURIComponent(page.handle)}`,
    (props) => props.userInfo?.uid && props.userInfo.handle?.toLowerCase() === page.handle.toLowerCase()
  );
  const query = `handle=@${encodeURIComponent(page.handle)}&lang=${page.lang}`;

  await fetchAllPages(`/api/v1/design-service/published/${userInfo.uid}/design?${query}`, (hits) => {
    hits.forEach((design) => page.designs.set(design.id, design));
    renderPage();
    return page === currentPage;
  });

  if (page === currentPage) {
    await addHotScores(page);
  }
}

async function loadModelPage(page) {
  const { design } = await getPageProps(
    `/${page.lang}/models/${page.modelId}`,
    (props) => props.design?.id === page.modelId
  );
  page.designs.set(design.id, design);
  renderPage();
}

// Makes sure the container ends with the panel for the given design (or has none if there is no design).
// MakerWorld reuses elements when lists are sorted or filtered, so an existing panel may be outdated.
function syncPanel(container, design, createPanel) {
  const panels = [...container.children].filter((child) => child.hasAttribute(PANEL_ATTRIBUTE));
  const current = design && panels.find((panel) => panel.getAttribute(PANEL_ATTRIBUTE) === String(design.id));

  panels.filter((panel) => panel !== current).forEach((panel) => panel.remove());
  if (design && !current) {
    container.appendChild(createPanel(design, currentPage.region));
  }
}

function renderMakerCards(page) {
  const cards = new Set();

  document.querySelectorAll('a[href*="/models/"]').forEach((link) => {
    const linkedPage = parsePage(link.pathname);
    const card = link.parentElement;

    // Only the cover link sits directly in the card. Links to a print profile are not about the whole design.
    if (linkedPage?.type !== 'model' || link.hash.startsWith('#profileId') || !card || cards.has(card)) {
      return;
    }
    if (!link.dataset.trackid && !card.dataset.trackid && !link.querySelector('img')) {
      return;
    }

    cards.add(card);
    syncPanel(card, page.designs.get(linkedPage.modelId), createCardPanel);
  });
}

function renderModelPanel(page) {
  // The page has a desktop and a mobile version of this box, only one of which is visible
  document.querySelectorAll('.profile-module-box').forEach((container) => {
    syncPanel(container, page.designs.get(page.modelId), createModelPanel);
  });
}

function renderPage() {
  if (!currentPage || currentPage.designs.size === 0) {
    return;
  }

  if (currentPage.type === 'maker') {
    renderMakerCards(currentPage);
  } else {
    renderModelPanel(currentPage);
  }
}

let currentPage = null;

async function checkPageTypeAndLoadData() {
  const page = parsePage(window.location.pathname);
  const key = page && [page.type, page.lang, page.handle || page.modelId].join('/');

  // Switching between the tabs of a maker page changes the URL, but not the data
  if (key && key === currentPage?.key) {
    return;
  }

  document.querySelectorAll(`[${PANEL_ATTRIBUTE}]`).forEach((panel) => panel.remove());
  currentPage = page && { ...page, key, designs: new Map() };
  if (!page) {
    return;
  }

  const loadingPage = currentPage;
  try {
    loadingPage.region = await getStoredRegion();
    await (loadingPage.type === 'maker' ? loadMakerPage(loadingPage) : loadModelPage(loadingPage));
  } catch (error) {
    console.error('Error loading MakerWorld data:', error);
  }
}

checkPageTypeAndLoadData();

// MakerWorld loads cards while scrolling and navigates without reloading, so keep the page in sync.
// Changes are handled in batches; rendering again when everything is in place changes nothing.
let isUpdateScheduled = false;

new MutationObserver(() => {
  if (isUpdateScheduled) {
    return;
  }

  isUpdateScheduled = true;
  setTimeout(() => {
    isUpdateScheduled = false;
    checkPageTypeAndLoadData();
    renderPage();
  }, 200);
}).observe(document.body, { childList: true, subtree: true });

// Going to a page that is already rendered may not change the document
setInterval(checkPageTypeAndLoadData, 1000);
