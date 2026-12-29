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

// MakerWorld no longer publishes how many points a model earns. Since March 18, 2026 points are paid daily and
// depend on factors that are not public, such as quality ratings and the age of the model:
// https://makerworld.com/en/community/post/1676111
//
// The numbers below are therefore an estimate. They use the last published tiers, scaled to match the points
// actually paid for models released after that change. Individual models can earn considerably more or less.
const MODEL_TIERS = [
  { upTo: 50, pointsPerDownload: 15 / 10 },
  { upTo: 500, pointsPerDownload: 12 / 25 },
  { upTo: 1000, pointsPerDownload: 20 / 50 },
  { upTo: Infinity, pointsPerDownload: 30 / 100 },
];
const PROFILE_TIERS = [
  { upTo: 50, pointsPerDownload: 3 / 10 },
  { upTo: 500, pointsPerDownload: 3 / 25 },
  { upTo: 1000, pointsPerDownload: 5 / 50 },
  { upTo: Infinity, pointsPerDownload: 8 / 100 },
];
const MODEL_SCALE = { regular: 0.6, exclusive: 0.95 };
const PROFILE_SCALE = { regular: 0.7, exclusive: 0.8 };

// Points per boost are published: https://makerworld.com/en/faq
const POINTS_PER_BOOST = { regular: 12, exclusive: 15 };

// Adds up the points of every tier reached. A successful print counts as two downloads.
function calculateTierPoints(tiers, { downloadCount, printCount }) {
  const totalDownloads = downloadCount + printCount * 2;
  let points = 0;
  let tierStart = 0;

  tiers.forEach(({ upTo, pointsPerDownload }) => {
    points += Math.max(0, Math.min(totalDownloads, upTo) - tierStart) * pointsPerDownload;
    tierStart = upTo;
  });

  return points;
}

// Adds up the points of the designer's own print profiles. Profiles only earn points with a rating of 4 or higher.
function calculateProfileTierPoints(design) {
  return (design.instances || [])
    .filter(
      (instance) =>
        instance.instanceCreator?.uid === design.designCreator?.uid &&
        instance.ratingScoreTotal / instance.ratingCount >= 4
    )
    .reduce((points, instance) => points + calculateTierPoints(PROFILE_TIERS, instance), 0);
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
  const type = design.isExclusive ? 'exclusive' : 'regular';

  // Lists of designs have the number of boosts in boostCnt, model pages in boostInfo
  const boostCount = design.boostCnt ?? design.boostInfo?.total ?? 0;

  const downloadPoints = Math.round(calculateTierPoints(MODEL_TIERS, design) * MODEL_SCALE[type]);
  const printProfilePoints = Math.round(calculateProfileTierPoints(design) * PROFILE_SCALE[type]);
  const boostPoints = boostCount * POINTS_PER_BOOST[type];

  return {
    downloadPoints,
    printProfilePoints,
    boostPoints,
    giftCardValue: (((downloadPoints + printProfilePoints + boostPoints) / points) * rate).toFixed(2),
  };
}

// Creates the elements showing the points and value of a design. Estimated numbers start with "~".
function createRewardElements(design, region) {
  const { downloadPoints, printProfilePoints, boostPoints, giftCardValue } = calculateRewards(design, region);

  return {
    money: createStyledElementWithIcon(
      'icons/money.svg',
      'fa-money-class',
      'Estimated Gift Card Value',
      `~${giftCardValue}`
    ),
    downloads: createStyledElementWithIcon(
      'icons/download.svg',
      'fa-download-class',
      'Estimated Download Rewards',
      `~${downloadPoints}`,
      'points'
    ),
    profiles: createStyledElementWithIcon(
      'icons/print.svg',
      'fa-print-class',
      'Estimated Print Profile Rewards',
      `~${printProfilePoints}`,
      'points'
    ),
    boosts: createStyledElementWithIcon(
      'icons/boost.svg',
      'fa-boost-class',
      'Boost Rewards',
      boostPoints,
      'points'
    ),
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

// Creates the panel with additional information shown on a design card
function createCardPanel(design, region) {
  const rewards = createRewardElements(design, region);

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

  gridContainer.appendChild(rewards.money);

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

  rewards.profiles.style.justifySelf = 'end';
  gridContainer.append(rewards.downloads, rewards.profiles, rewards.boosts);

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
  const rewards = createRewardElements(design, region);

  const panel = document.createElement('div');
  panel.setAttribute(PANEL_ATTRIBUTE, design.id);
  panel.style.padding = '12px 24px';

  const rewardsContainer = document.createElement('div');
  rewardsContainer.style.display = 'flex';
  rewardsContainer.style.justifyContent = 'space-between';
  rewardsContainer.style.alignItems = 'center';
  rewardsContainer.style.marginBottom = '8px';
  rewardsContainer.append(rewards.downloads, rewards.profiles, rewards.boosts, rewards.money);
  panel.appendChild(rewardsContainer);

  if (design.contest && design.contest.contestName) {
    panel.appendChild(
      createStyledElementWithIcon('icons/contest.svg', 'fa-contest-class', 'Contest', design.contest.contestName)
    );
  }

  return panel;
}

async function getStoredRegion() {
  return new Promise((resolve) => {
    chrome.storage.local.get('selectedRegion', (data) => {
      const region = data.selectedRegion || 'Global';
      resolve(region);
    });
  });
}

// Gift card prices in the MakerWorld points shop, checked on December 28, 2026
function getConversionRate(region) {
  const rates = {
    US: { points: 490, rate: 40, symbol: '$' },
    EU: { points: 524, rate: 40, symbol: '€' },
    UK: { points: 535, rate: 35, symbol: '£' },
    CA: { points: 504, rate: 55, symbol: 'C$' },
    AU: { points: 511, rate: 65, symbol: 'A$' },
    JP: { points: 502, rate: 5300, symbol: '¥' },
    KR: { points: 490, rate: 58000, symbol: '₩' },
    ASIA: { points: 490, rate: 40, symbol: '$' },
    Global: { points: 490, rate: 40, symbol: '$' },
  };

  return rates[region] || rates['Global'];
}

// Requests a path on the current site, trying again when the connection drops for a moment
async function fetchWithRetry(path) {
  const retryDelays = [1000, 3000];

  for (;;) {
    try {
      return await fetch(`${window.location.origin}${path}`);
    } catch (error) {
      // fetch only throws if there was no response at all; HTTP errors are left to the caller
      if (retryDelays.length === 0) {
        throw error;
      }
      const delay = retryDelays.shift();
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

async function fetchJson(path) {
  const response = await fetchWithRetry(path);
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

  const response = await fetchWithRetry(path);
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

// MakerWorld only gives designs a hot score for about 19 weeks. The limit is a bit higher to be safe.
const HOT_SCORE_MAX_AGE_DAYS = 180;

function canHaveHotScore(design) {
  const ageInDays = (Date.now() - new Date(design.publishTime || design.createTime)) / (24 * 60 * 60 * 1000);
  return design.hasLike && !(ageInDays > HOT_SCORE_MAX_AGE_DAYS);
}

// Adds the hot score, which MakerWorld only returns in the visitor's own list of liked designs
async function addHotScores(page) {
  const missing = new Set([...page.designs.values()].filter(canHaveHotScore).map((design) => design.id));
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
