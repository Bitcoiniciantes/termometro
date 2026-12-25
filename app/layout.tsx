import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import Script from "next/script";
import "./globals.css";
import "./nexus.css";

const geistSans=Geist({variable:"--font-geist-sans",subsets:["latin"]});
const geistMono=Geist_Mono({variable:"--font-geist-mono",subsets:["latin"]});

export const viewport: Viewport = {
 width: "device-width",
 initialScale: 1,
 viewportFit: "cover",
};

export const metadata:Metadata={
 title:"Term\u00f4metro | Mercado em leitura",
 description:"Term\u00f4metro t\u00e9cnico transparente para ativos, sem IA e sem caixa-preta.",
 icons:{icon:"./icon.svg"}
};

export default function RootLayout({children}:{children:React.ReactNode}){
 return <html lang="pt-BR"><body className={`${geistSans.variable} ${geistMono.variable}`}>
  <Script async src="https://www.googletagmanager.com/gtm.js?id=GTM-WR6LKP97" strategy="afterInteractive" />
  <Script id="google-tag-manager-init" strategy="afterInteractive">{`
   window.dataLayer = window.dataLayer || [];
   function gtag(){dataLayer.push(arguments);}
   gtag('js', new Date());
  `}</Script>
  <Script id="fear-greed-loader" strategy="afterInteractive">{`
   (() => {
    const initFearGreed = () => {
     if (document.getElementById('fng-root') && window.BIWidgets && window.BIWidgets.fearGreed && !window.__fngInitialized) {
      window.__fngInitialized = true;
      window.BIWidgets.fearGreed();
     }
    };
    const loadScript = (src, onDone) => {
     const existing = document.querySelector('script[data-bi-src="' + src + '"]');
     if (existing) {
      if (existing.dataset.biLoaded === '1') { onDone(); return; }
      existing.addEventListener('load', onDone, { once: true });
      return;
     }
     const s = document.createElement('script');
     s.src = src;
     s.dataset.biSrc = src;
     s.addEventListener('load', () => { s.dataset.biLoaded = '1'; onDone(); }, { once: true });
     document.body.appendChild(s);
    };
    loadScript('/assets/js/bi-runtime.js', () => {
     loadScript('/assets/js/widgets/fear-greed.js', initFearGreed);
    });
   })();
  `}</Script>
  {children}
  <Script id="worker-counter" strategy="afterInteractive">{`
   (() => {
    var WORKER_URL = 'https://floral-truth-af64.bitcoiniciantes.workers.dev';
    var SITE_NAME = 'termometro';
    var el = document.querySelector('[data-goatcounter-total]');
    var today = new Date().toISOString().slice(0, 10);
    var lastVisit = localStorage.getItem('btc_last_visit_' + SITE_NAME);
    
    if (lastVisit === today) {
     fetch(WORKER_URL + '/total?site=' + SITE_NAME)
      .then(r => r.json())
      .then(data => {
       if (el && data.count !== undefined) el.textContent = data.count.toLocaleString('pt-BR');
      })
      .catch(() => {});
    } else {
     localStorage.setItem('btc_last_visit_' + SITE_NAME, today);
     fetch(WORKER_URL + '/count?site=' + SITE_NAME)
      .then(r => r.json())
      .then(data => {
       if (el && data.count !== undefined) el.textContent = data.count.toLocaleString('pt-BR');
      })
      .catch(() => {
       fetch(WORKER_URL + '/total?site=' + SITE_NAME)
        .then(r => r.json())
        .then(data => {
         if (el && data.count !== undefined) el.textContent = data.count.toLocaleString('pt-BR');
        })
        .catch(() => {});
      });
    }
   })();
  `}</Script>
  <Script src='https://static.cloudflareinsights.com/beacon.min.js' data-cf-beacon='{"token": "023b8944136f45f7852b6de1b1e2c662"}' strategy="afterInteractive" />
 </body></html>;
}



