  // ==UserScript==
  // @name         Sonarr/Radarr/Lidarr - ext.to Button
  // @namespace    local.arr-ext-to-button
  // @version      1.3.3
  // @description  Adds a button on Sonarr series pages, Radarr movie pages (via IMDb ID) and Lidarr album pages (via artist/album search) that opens ext.to
  // @homepageURL  https://github.com/ocococococ/userscripts
  // @downloadURL  https://raw.githubusercontent.com/ocococococ/userscripts/main/arr-ext-to-button.user.js
  // @updateURL    https://raw.githubusercontent.com/ocococococ/userscripts/main/arr-ext-to-button.user.js
  // @match        http://videostation.local/*
  // @grant        GM_getValue
  // @grant        GM_setValue
  // @grant        window.onurlchange
  // @run-at       document-idle
  // ==/UserScript==

  (function () {
    'use strict';

    const { port } = location;
    if (!['8989', '8310', '8686'].includes(port)) return;

    const BUTTON_CLASS = 'exttoimdb-button';
    const IMDB_LINK_SELECTOR = 'a[href*="imdb.com/title/tt" i]';
    const IMDB_ID_RE = /imdb\.com\/title\/(tt\d+)/i;
    const IMDB_PAGE_RE = port === '8989' ? /^\/series\/[^/]+/ : /^\/movie\/[^/]+/;
    const LINK_BLOCK_SELECTOR = '[class*="DetailsLinks"][class*="linkBlock"]';
    const imdbButtons = new Map();

    function extractImdbId(href) {
      const match = href.match(IMDB_ID_RE);
      return match ? match[1] : null;
    }

    function createButton(href, label, title) {
      const button = document.createElement('a');
      button.className = BUTTON_CLASS;
      button.textContent = label;
      button.title = title;
      button.href = href;
      button.target = '_blank';
      button.rel = 'noopener noreferrer';
      return button;
    }

    function createStyledButton(href, label, title) {
      const button = createButton(href, label, title);
      button.style.cssText = [
        'display:inline-flex',
        'align-items:center',
        'margin-left:6px',
        'padding:1px 10px',
        'border-radius:4px',
        'line-height:1.6',
        'background:#35c5f4',
        'color:#fff',
        'font-size:13px',
        'font-weight:600',
        'text-decoration:none',
        'cursor:pointer',
        'vertical-align:middle',
      ].join(';');
      return button;
    }

    function createImdbButton(link, href, title) {
      const label = link.querySelector(':scope > span[class]');
      if (!link.className && !label) return createStyledButton(href, 'ext.to', title);

      // Reuse the IMDb badge's classes so ext.to follows the same layout.
      const button = createButton(href, 'ext.to', title);
      button.className = `${link.className} ${BUTTON_CLASS}`.trim();
      let badge = button;
      if (label) {
        badge = document.createElement('span');
        badge.className = label.className;
        badge.textContent = button.textContent;
        button.replaceChildren(badge);
      }
      badge.style.backgroundColor = '#35c5f4';
      badge.style.borderColor = '#35c5f4';
      return button;
    }

    function syncImdbButton(link, imdbId) {
      const href = `https://ext.to/browse/?imdb_id=${encodeURIComponent(imdbId)}`;
      const title = `Search ext.to for ${imdbId}`;
      const parent = link.parentElement;
      const linkBlock = parent?.firstElementChild === link && parent.matches(LINK_BLOCK_SELECTOR)
        ? parent
        : null;
      const anchor = linkBlock || link;
      const previous = imdbButtons.get(link);
      if (previous?.element.previousElementSibling === anchor) {
        if (previous.button.href !== href) {
          previous.button.href = href;
          previous.button.title = title;
        }
        return;
      }

      previous?.element.remove();
      const button = createImdbButton(link, href, title);
      let element = button;
      if (linkBlock) {
        element = document.createElement('div');
        element.className = linkBlock.className;
        element.append(button);
      }
      anchor.after(element);
      imdbButtons.set(link, { element, button });
    }

    function syncImdbButtons() {
      const links = new Map();
      if (IMDB_PAGE_RE.test(location.pathname)) {
        for (const link of document.querySelectorAll(IMDB_LINK_SELECTOR)) {
          const imdbId = extractImdbId(link.href);
          if (imdbId) links.set(link, imdbId);
        }
      }

      for (const [link, { element }] of imdbButtons) {
        if (links.has(link)) continue;
        element.remove();
        imdbButtons.delete(link);
      }

      for (const [link, imdbId] of links) {
        syncImdbButton(link, imdbId);
      }
    }

    // --- Lidarr: albums have no IMDb link, so search ext.to by artist + album
    // title instead, resolved via Lidarr's own (same-origin) API. ---

    const LIDARR_BUTTON_ID = 'exttoimdb-lidarr-button';

    // Asked for once (via prompt()) the first time it's needed, then cached
    // in Tampermonkey's storage - never hardcoded here.
    function getLidarrApiKey() {
      let key = GM_getValue('LIDARR_API_KEY');
      if (!key) {
        key = prompt('Enter your Lidarr API key (Settings -> General -> Security in Lidarr). Asked once, then stored locally.')?.trim();
        if (key) GM_setValue('LIDARR_API_KEY', key);
      }
      return key || null;
    }

    function getAlbumIdFromPath() {
      const match = /^\/album\/([^/]+)\/?$/.exec(location.pathname);
      return match ? match[1] : null;
    }

    let lidarrAlbumId = null;
    let lidarrLookup = null;
    let lidarrQuery = null;
    let lidarrFallbackTimer;
    let lidarrAllowFallback = false;

    // The "Links" badge (Discogs/AllMusic/etc.) sits in the same details row as
    // duration/release date/size/type; its class names are content-hashed by
    // Lidarr's build (e.g. AlbumDetails-links-XXXXX), so match by prefix.
    function findLinksAnchor() {
      const linksLabel = document.querySelector('[class*="AlbumDetails-links-"]');
      const badge = linksLabel?.closest('[class*="AlbumDetails-detailsLabel-"]');
      return badge?.parentElement || null;
    }

    function placeLidarrButton() {
      if (!lidarrQuery) return;

      const anchor = findLinksAnchor();
      const existing = document.getElementById(LIDARR_BUTTON_ID);
      if (anchor && existing && anchor.nextElementSibling === existing) return;
      if (!anchor && (existing || !lidarrAllowFallback)) return;

      existing?.remove();
      const href = `https://ext.to/browse/?q=${encodeURIComponent(lidarrQuery)}&cat=3`;
      const button = createStyledButton(href, 'Search ext.to', `Search ext.to for ${lidarrQuery}`);
      button.id = LIDARR_BUTTON_ID;

      if (anchor) {
        button.style.marginLeft = '8px';
        anchor.after(button);
      } else {
        button.style.cssText += ';position:fixed;bottom:20px;right:20px;z-index:2147483647;box-shadow:0 2px 8px rgba(0,0,0,0.3);';
        document.body.appendChild(button);
      }
    }

    async function syncLidarrButton() {
      const albumId = getAlbumIdFromPath();
      if (albumId === lidarrAlbumId) {
        placeLidarrButton();
        return;
      }

      lidarrAlbumId = albumId;
      lidarrLookup?.abort();
      lidarrLookup = null;
      lidarrQuery = null;
      clearTimeout(lidarrFallbackTimer);
      lidarrAllowFallback = false;
      document.getElementById(LIDARR_BUTTON_ID)?.remove();
      if (!albumId) return;

      const apiKey = getLidarrApiKey();
      if (!apiKey) return;

      const lookup = new AbortController();
      lidarrLookup = lookup;
      try {
        const res = await fetch(`${location.origin}/api/v1/album`, {
          headers: { 'X-Api-Key': apiKey },
          signal: lookup.signal,
        });
        if (!res.ok) return;

        const albums = await res.json();
        if (lookup.signal.aborted || albumId !== getAlbumIdFromPath()) return;
        const album = albums.find((a) => a.foreignAlbumId === albumId || String(a.id) === albumId);
        if (!album) return;

        lidarrQuery = `${album.artist?.artistName || ''} ${album.title}`;
        placeLidarrButton();
        lidarrFallbackTimer = setTimeout(() => {
          lidarrAllowFallback = true;
          void syncLidarrButton();
        }, 5000);
      } catch (err) {
        if (!lookup.signal.aborted) console.error('[arr ext.to button] Lidarr lookup failed', err);
      }
    }

    // The apps navigate in place and can render or update their links after the URL changes.
    const syncButtons = port === '8686' ? syncLidarrButton : syncImdbButtons;
    const observer = new MutationObserver(syncButtons);
    observer.observe(document.documentElement, { childList: true, subtree: true, attributeFilter: ['href'] });
    window.addEventListener(window.onurlchange === null ? 'urlchange' : 'popstate', syncButtons);

    syncButtons();
  })();
