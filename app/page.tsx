"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { OrbitalMenu } from "./components/orbital-menu/OrbitalMenu";
import PriceStructureChart from "./PriceStructureChart";
import AiAnalysisCard from "./AiAnalysisCard";
import NuplBar from "./NuplBar";
import StockTickerBar from "./StockTickerBar";
import ConfluencePanel from "./ConfluencePanel";
import { BtcRadarReversal } from "./BtcRadarReversal";
import RsiProjetadoCard from "./RsiProjetadoCard";
import "./brake-radar.css";
import "./radar-reversal.css";
import FearGreedCard from "./FearGreedCard";
import { GlobalAlertProvider } from "./GlobalAlertContext";
import { GlobalAlertRenderer } from "./GlobalAlertRenderer";
import { AlertPanel } from "./AlertPanel";
import { analyze, avg, scoreDistanceLabel, scoreLabel } from "../lib/analysis";
import { buildConfluence } from "../lib/confluence";
import { fetchBitcoinNupl, fetchLiveStockMarket, fetchMarket, fetchMultiRsi } from "../lib/api";
import { mapSettledWithConcurrency } from "../lib/concurrency";
import { subscribeLiveKline, subscribeLivePrice, type LiveKlineTick, type LivePriceStatus } from "../lib/live-price";
import { applyKlineQuoteVolume } from "../lib/chart-engine";
import { defaults, displayAsset, intervals, isCryptoAsset, marketSymbols, rsiLabelByPeriod, staticAssets } from "../lib/config";
import {
  cleanHeaderAsset,
  currencyForAsset,
  formatAssetFullName,
  formatAssetTitle,
  inferAssetMarket,
  isB3Asset,
  isBinanceStreamTicker,
  normalizeMarketAsset,
  periodsForMarket,
  resolvePeriodForMarket,
  type ChartMarket,
} from "../lib/market-search";
import { calculateAlertLevels } from "../lib/alert-levels";
import type { BiasItem, Candle, MarketData, MultiRsi, NuplReading, Signal } from "../lib/types";

const periodOptions = ["15M", "1H", "4H", "1D", "1S", "1M"];

const cardNavItems = [
  { id: "grafico", label: "Gráfico" },
  { id: "radar-reversao", label: "Faca Caindo" },
  { id: "termometro", label: "Termômetro do Ativo" },
  { id: "radar-compra-venda", label: "Radar Compra × Venda" },
  { id: "rsi-geral", label: "RSI Geral Pro" },
  { id: "analista-digital", label: "Analista IA" },
  { id: "nexus", label: "NEXUS" },
  { id: "fng-root", label: "Fear & Greed Index" },
  { id: "rsi-projetado", label: "RSI Projetado" },
  { id: "alertas", label: "Alertas de Preço" },
  { id: "regras", label: "Raio-X da Nota" },
] as const;

const fallbackSignals:Signal[] = [
  {
    title:"Aguardando mercado",
    summary:"Sem dados suficientes",
    score:0,
    group:"Dados",
    detail:"Os sinais serão calculados quando os candles reais forem carregados.",
  },
];
function PeriodScoreStrip({periods,scores,active}:{periods:readonly string[];scores:Record<string,number|null>;active:string}){return <div className="periodScoreStrip" aria-label="Notas do radar por período">{periods.map(itemPeriod=>{const value=scores[itemPeriod],tone=value===null||value===undefined?"loading":value>=20?"buy":value<=-20?"sell":"neutral";return <span key={`score-${itemPeriod}`} className={`${tone} ${active===itemPeriod?"active":""}`} title={`${itemPeriod}: ${value===null||value===undefined?"carregando":`${value>0?"+":""}${value}`}`}>{value===null||value===undefined?"…":`${value>0?"+":""}${value}`}</span>})}</div>}
function freshnessLabel(updatedAt:number|undefined,now:number){if(!updatedAt||!now)return 'ÚLTIMA CONSULTA';const seconds=Math.max(0,Math.floor((now-updatedAt)/1000));if(seconds<60)return `ÚLTIMA CONSULTA HÁ ${seconds}s`;const minutes=Math.floor(seconds/60);if(minutes<60)return `ÚLTIMA CONSULTA HÁ ${minutes}min`;return `ÚLTIMA CONSULTA ÀS ${new Date(updatedAt).toLocaleTimeString('pt-BR',{hour:'2-digit',minute:'2-digit'})}`}
function isCryptoUsdtMarket(cached:MarketData|null,asset:string){return Boolean(cached&&!staticAssets[asset]&&!isB3Asset(asset)&&(cached.pair.endsWith("/USDT")||cached.source==="Binance Public Market Data"))}
function hasObsoleteCryptoCache(asset:string,period:string){try{const saved=localStorage.getItem(`termometro-market-${asset}-${period}`),cached:MarketData|null=saved?JSON.parse(saved):null;return Boolean(cached&&cached.asset===asset&&isCryptoUsdtMarket(cached,asset)&&cached.candles.some(c=>typeof c.quoteVolume!=="number"||!Number.isFinite(c.quoteVolume)))}catch{return false}}
function readCachedMarket(asset:string,period:string):MarketData|null{try{const saved=localStorage.getItem(`termometro-market-${asset}-${period}`),cached:MarketData|null=saved?JSON.parse(saved):null;if(!cached||cached.asset!==asset||cached.candles.length<55)return null;if(isCryptoUsdtMarket(cached,asset)&&cached.candles.some(c=>typeof c.quoteVolume!=="number"||!Number.isFinite(c.quoteVolume))){try{localStorage.removeItem(`termometro-market-${asset}-${period}`)}catch{}return null}return{...cached,period}}catch{return null}}
function marketErrorMessage(error:unknown,asset:string){return error instanceof Error&&error.message?error.message:staticAssets[asset]?`Dados de ${displayAsset(asset)} temporariamente indisponíveis`:"Ativo indisponível ou bloqueado pela fonte"}
function Termometro(){
 const [ticker,setTicker]=useState("BTC"),[query,setQuery]=useState(""),[period,setPeriod]=useState("15M"),[selectedMarketHint,setSelectedMarketHint]=useState<ChartMarket|null>(null),[open,setOpen]=useState<number|null>(null),[signalsExpanded,setSignalsExpanded]=useState(false),[assets,setAssets]=useState<string[]>(()=>{if(typeof window==="undefined")return defaults;try{const stored:string[]|null=JSON.parse(localStorage.getItem("termometro-assets")||"null");return stored?[...new Set([...defaults,...stored.filter(asset=>asset!=="SOL")])]:defaults}catch{return defaults}});
 const [market,setMarket]=useState<MarketData|null>(null),[loading,setLoading]=useState(true),[marketError,setMarketError]=useState("");
 const [multiRsi,setMultiRsi]=useState<MultiRsi|null>(null),[multiRsiLoading,setMultiRsiLoading]=useState(true);
 const [nupl,setNupl]=useState<NuplReading|null>(null);
  const [ranking,setRanking]=useState<BiasItem[]>([]);
  const [quickChanges,setQuickChanges]=useState<Record<string,number>>({});
 const [periodScoreState,setPeriodScoreState]=useState<{asset:string;scores:Record<string,number|null>}>({asset:"",scores:{}});
 const [clock,setClock]=useState(()=>Date.now());
 const [aiRunKey,setAiRunKey]=useState(0);
  const [cardsMenuOpen,setCardsMenuOpen]=useState(false),[activeCard,setActiveCard]=useState("");
  const highlightedCardRef=useRef<HTMLElement|null>(null);
 const [liveQuote,setLiveQuote]=useState<{asset:string;price:number;updatedAt:number}|null>(null),[liveStatus,setLiveStatus]=useState<LivePriceStatus>("off");
 const [liveKline,setLiveKline]=useState<{asset:string;period:string;tick:LiveKlineTick}|null>(null);
 useEffect(()=>{const timer=window.setInterval(()=>setClock(Date.now()),1000);return()=>window.clearInterval(timer)},[]);
 const isYahooSource=Boolean(staticAssets[ticker])||isB3Asset(ticker)||selectedMarketHint==="STOCKS"||selectedMarketHint==="B3"||(market?.asset===ticker&&market.source==="Yahoo Finance");
 const liveEligible=!isYahooSource&&market?.asset===ticker&&market.source==="Binance Public Market Data"&&isBinanceStreamTicker(ticker);
 useEffect(()=>{setLiveQuote(null);if(!liveEligible){setLiveStatus("off");return}return subscribeLivePrice(ticker,{onStatus:setLiveStatus,onPrice:tick=>setLiveQuote({asset:ticker,price:tick.price,updatedAt:Date.now()})})},[ticker,liveEligible]);
 useEffect(()=>{setLiveKline(null);if(!liveEligible)return;const interval=intervals[period]||"1d";return subscribeLiveKline(ticker,interval,{onKline:tick=>setLiveKline({asset:ticker,period,tick})})},[ticker,period,liveEligible]);
 const [allLivePrices,setAllLivePrices]=useState<Record<string,number>>({});
 useEffect(()=>{const cleanups:Array<() => void>=[];assets.forEach(asset=>{if(staticAssets[asset]||!isBinanceStreamTicker(asset))return;const sub=subscribeLivePrice(asset,{onStatus:()=>{},onPrice:tick=>{setAllLivePrices(prev=>({...prev,[asset]:tick.price}))}});cleanups.push(sub)});return()=>cleanups.forEach(fn=>fn())},[assets]);
 useEffect(()=>{let active=true;async function load(){try{const data=await fetchBitcoinNupl();if(active)setNupl(data)}catch{if(active)setNupl(null)}}load();const timer=window.setInterval(load,600000);return()=>{active=false;window.clearInterval(timer)}},[]);
 const [previousReading,setPreviousReading]=useState<{period:string;score:number}|null>(null);
 const loadMarket=(asset:string,targetPeriod:string,signal?:AbortSignal,marketHint?:ChartMarket|null)=>{if(staticAssets[asset])return fetchMarket(asset,targetPeriod,signal);if(marketHint==="B3"||isB3Asset(asset)||marketHint==="STOCKS")return fetchLiveStockMarket(asset,targetPeriod,signal);if(marketHint==="CRIPTO")return fetchMarket(asset,targetPeriod,signal);return fetchMarket(asset,targetPeriod,signal).catch(()=>fetchLiveStockMarket(asset,targetPeriod,signal))};
 useEffect(()=>{const controller=new AbortController();loadMarket(ticker,'1H',controller.signal,selectedMarketHint).then(data=>{const reading=analyze(data);if(reading&&!controller.signal.aborted)setPreviousReading({period:'1H',score:reading.score})}).catch(()=>{if(!controller.signal.aborted)setPreviousReading(null)});return()=>controller.abort()},[ticker,selectedMarketHint]);
 const loadMarketForDisplay=(asset:string,targetPeriod:string,signal?:AbortSignal,marketHint?:ChartMarket|null)=>loadMarket(asset,targetPeriod,signal,marketHint).catch((error:unknown)=>{if(signal?.aborted||!hasObsoleteCryptoCache(asset,targetPeriod))throw error;readCachedMarket(asset,targetPeriod);return loadMarket(asset,targetPeriod,signal,marketHint)});
 const [usingCached,setUsingCached]=useState(false);
 useEffect(()=>{if(!market||market.asset!==ticker||usingCached)return;try{localStorage.setItem(`termometro-market-${ticker}-${period}`,JSON.stringify(market))}catch{}},[market,ticker,period,usingCached]);
 const retryMarket=()=>{setLoading(true);setMarketError('');setUsingCached(false);loadMarketForDisplay(ticker,period,undefined,selectedMarketHint).then(data=>{setMarket(data);setMarketError('')}).catch(error=>{const cached=readCachedMarket(ticker,period);setMarket(cached);setUsingCached(!!cached);setMarketError(marketErrorMessage(error,ticker))}).finally(()=>setLoading(false))};
 const [periodFeedback,setPeriodFeedback]=useState(""),[showPeriodHelp,setShowPeriodHelp]=useState(false);
 useEffect(()=>{const controller=new AbortController();loadMarketForDisplay(ticker,period,controller.signal,selectedMarketHint).then(data=>{if(controller.signal.aborted)return;setMarket(data);setMarketError('');setUsingCached(false);setPeriodFeedback(current=>current?("✓ Termômetro atualizado para "+period):"")}).catch(error=>{if(controller.signal.aborted)return;const cached=readCachedMarket(ticker,period);setMarket(cached);setUsingCached(!!cached);setMarketError(marketErrorMessage(error,ticker))}).finally(()=>{if(!controller.signal.aborted)setLoading(false)});return()=>controller.abort()},[ticker,period,selectedMarketHint]);
 useEffect(()=>{const controller=new AbortController();fetchMultiRsi(ticker,controller.signal).then(data=>{if(!controller.signal.aborted)setMultiRsi(data)}).catch(()=>{if(!controller.signal.aborted)setMultiRsi(null)}).finally(()=>{if(!controller.signal.aborted)setMultiRsiLoading(false)});return()=>controller.abort()},[ticker]);
 useEffect(()=>{const controller=new AbortController();mapSettledWithConcurrency(assets,3,(asset)=>loadMarket(asset,period,controller.signal)).then(results=>{if(controller.signal.aborted)return;const next=results.flatMap(result=>{if(result.status!=="fulfilled")return[];const reading=analyze(result.value);return reading?[{asset:result.value.asset,score:reading.score,confidence:reading.confidence,change:reading.change,rsi:reading.rsi}]:[]});setRanking(next.sort((a,b)=>b.score-a.score))});return()=>controller.abort()},[assets,period]);
  const quickPending=useRef(false);
  useEffect(()=>{let active=true;const load=async()=>{if(quickPending.current)return;quickPending.current=true;try{const next:Record<string,number>={};const results=await Promise.all(assets.filter(isCryptoAsset).map(async asset=>{try{const response=await fetch(`https://data-api.binance.vision/api/v3/ticker/24hr?symbol=${asset}USDT`,{cache:"no-store"});const quote=await response.json();const change=Number(quote.priceChangePercent);return Number.isFinite(change)?[asset,change] as const:null}catch{return null}}));for(const item of results)if(item)next[item[0]]=item[1];const pending=assets.filter(asset=>!(asset in next));if(pending.length){const external=await Promise.all(pending.map(async asset=>{try{const symbol=marketSymbols[asset]??asset;const response=await fetch(`https://bitcoiniciantes-ia.bitcoiniciantes.workers.dev/api/candles?asset=${encodeURIComponent(symbol)}&period=1H`,{cache:"no-store"});const body=await response.json(),candles=Array.isArray(body?.candles)?body.candles:[],last=Number(candles.at(-1)?.close),reference=Number(candles.at(-25)?.close);return Number.isFinite(last)&&Number.isFinite(reference)&&reference>0?[asset,(last/reference-1)*100] as const:null}catch{return null}}));for(const item of external)if(item)next[item[0]]=item[1]}if(active)setQuickChanges(next)}finally{quickPending.current=false}};let timer:number|undefined;const visibility=()=>{if(timer!==undefined)window.clearInterval(timer);timer=undefined;if(document.hidden)return;void load();timer=window.setInterval(load,30000)};visibility();document.addEventListener("visibilitychange",visibility);return()=>{active=false;if(timer!==undefined)window.clearInterval(timer);document.removeEventListener("visibilitychange",visibility)}},[assets]);
 useEffect(()=>{const controller=new AbortController();setPeriodScoreState({asset:ticker,scores:{}});mapSettledWithConcurrency(periodOptions,3,(itemPeriod)=>loadMarket(ticker,itemPeriod,controller.signal)).then(results=>{if(controller.signal.aborted)return;setPeriodScoreState({asset:ticker,scores:Object.fromEntries(results.map((result,index)=>{if(result.status!=="fulfilled")return[periodOptions[index],null];const reading=analyze(result.value);return[periodOptions[index],reading?.score??null]}))})});return()=>controller.abort()},[ticker]);
 const notifyParentAiContext=(asset:string,nextPeriod:string)=>{if(typeof window!=="undefined"&&window.parent!==window)window.parent.postMessage({type:"termometro:ai-context-changed",asset,period:nextPeriod},"https://estudebitcoin.pages.dev")};
 const changePeriod=(nextPeriod:string)=>{if(nextPeriod===period){setPeriodFeedback("✓ "+nextPeriod+" já está selecionado");return}notifyParentAiContext(ticker,nextPeriod);const currentReading=analyze(market);if(currentReading)setPreviousReading({period,score:currentReading.score});setLoading(true);setMarketError("");setUsingCached(false);setPeriodFeedback("Atualizando termômetro para "+nextPeriod+"…");setPeriod(nextPeriod)};
 useEffect(()=>{if(!periodFeedback)return;const timer=window.setTimeout(()=>setPeriodFeedback(""),3200);return()=>window.clearTimeout(timer)},[periodFeedback]);
  const selectAsset=(asset:string,nextPeriod="1D",marketHint:ChartMarket|null=null)=>{notifyParentAiContext(asset,nextPeriod);setLoading(true);setMarketError("");setUsingCached(false);setPreviousReading(null);if(asset!==ticker)setMultiRsiLoading(true);setSelectedMarketHint(marketHint);setPeriod(nextPeriod);setTicker(asset)};
  const searchFromFullscreen=(rawQuery:string,targetMarket:ChartMarket)=>{const normalized=normalizeMarketAsset(rawQuery,targetMarket);if(!normalized)return false;const nextPeriod=resolvePeriodForMarket(period,targetMarket);selectAsset(normalized,nextPeriod,targetMarket);return true};

 const cleanAsset=(value:string)=>cleanHeaderAsset(value);
 const closeKeyboard=()=>{if(typeof document!=="undefined"&&document.activeElement instanceof HTMLElement)document.activeElement.blur()};
 const analyzeQuery=()=>{const clean=cleanAsset(query);if(clean){selectAsset(clean,"1D",isB3Asset(clean)?"B3":null);setQuery("");closeKeyboard()}};
 const includeAsset=()=>{const clean=cleanAsset(query);if(!clean)return;const next=assets.includes(clean)?assets:[...assets,clean];setAssets(next);localStorage.setItem("termometro-assets",JSON.stringify(next));selectAsset(clean,"1D",isB3Asset(clean)?"B3":null);setQuery("");closeKeyboard()};
 const removeAsset=(asset:string)=>{if(defaults.includes(asset))return;const next=assets.filter(item=>item!==asset);setAssets(next);localStorage.setItem("termometro-assets",JSON.stringify(next));if(ticker===asset)selectAsset(next[0]||"BTC")};
  const goToCard=(id:string)=>{setCardsMenuOpen(false);setActiveCard(id);if(id==="regras")setSignalsExpanded(true);window.setTimeout(()=>{const raw=document.getElementById(id);if(!raw)return;const target=(raw.classList.contains("cardNavAnchor")&&raw.firstElementChild instanceof HTMLElement)?raw.firstElementChild:raw;const headerH=document.querySelector("header")?.getBoundingClientRect().height??64;const y=target.getBoundingClientRect().top+window.scrollY-headerH-16;window.scrollTo({top:Math.max(0,y),behavior:"smooth"});const element=target as HTMLElement;if(!element.hasAttribute("tabindex"))element.setAttribute("tabindex","-1");element.focus({preventScroll:true});highlightedCardRef.current?.classList.remove("cardNavHighlight");element.classList.add("cardNavHighlight");highlightedCardRef.current=element;window.setTimeout(()=>{element.classList.remove("cardNavHighlight");if(highlightedCardRef.current===element)highlightedCardRef.current=null},2400)},150)};
   const analysis=useMemo(()=>analyze(market),[market]); const confluence=useMemo(()=>buildConfluence(market,analysis,multiRsi),[market,analysis,multiRsi]); const loadedPeriodScores=periodScoreState.asset===ticker?periodScoreState.scores:{}; const currentPeriodScore=market?.asset===ticker&&market.period===period?analysis?.score:null; const displayedPeriodScores={...loadedPeriodScores,[period]:currentPeriodScore??loadedPeriodScores[period]}; const extreme=analysis?.extreme; const signals=analysis?.signals??fallbackSignals,score=analysis?.score??0,confidence=analysis?.confidence??0,change=analysis?.change??0;
 const livePrice=liveQuote?.asset===ticker?liveQuote.price:undefined;
 const currentPrice=livePrice??market?.candles.at(-1)?.close;
 const chartCandles=useMemo(()=>{if(!market||isYahooSource)return market?.candles??[];let candles=market.candles;if(livePrice){const withTicker=[...candles],last=withTicker.at(-1);if(last){withTicker[withTicker.length-1]={...last,close:livePrice,high:Math.max(last.high,livePrice),low:Math.min(last.low,livePrice)};candles=withTicker}}const klineTick=liveKline&&liveKline.asset===ticker&&liveKline.period===period&&market.period===period?liveKline.tick:null;if(klineTick){const withKline=[...candles],last=withKline.at(-1);if(last&&klineTick.candleTime===last.time){const withQuote=applyKlineQuoteVolume(last,klineTick.quoteVolume,klineTick.buyQuoteVolume);withKline[withKline.length-1]={...withQuote,volume:klineTick.volume};candles=withKline}else if(last&&klineTick.candleTime>last.time){withKline.push(applyKlineQuoteVolume({time:klineTick.candleTime,open:klineTick.open,high:klineTick.high,low:klineTick.low,close:klineTick.close,volume:klineTick.volume},klineTick.quoteVolume,klineTick.buyQuoteVolume)as Candle);candles=withKline}}return candles},[market,livePrice,isYahooSource,liveKline,ticker,period]);
 const recent=market?.candles.slice(-21,-1)??[],resistance=recent.length?Math.max(...recent.map(x=>x.high)):0,support=recent.length?Math.min(...recent.map(x=>x.low)):0;
 const tr=market?.candles.slice(-15).map((x,i,a)=>i?Math.max(x.high-x.low,Math.abs(x.high-a[i-1].close),Math.abs(x.low-a[i-1].close)):x.high-x.low)??[];
 const atrAbs=tr.length?avg(tr.slice(-14)):0,entry=resistance?resistance*1.002:0,stop=entry&&atrAbs?entry-atrAbs*1.5:0,target=entry&&stop?entry+(entry-stop)*2.5:0;
 const alertLevels=currentPrice?calculateAlertLevels({currentPrice,supportCandidate:support,resistanceCandidate:resistance,atr:atrAbs,period}):{support:0,resistance:0,today:0};
 const volumeRatio=market&&market.candles.length>21?market.candles.at(-1)!.volume/avg(market.candles.slice(-21,-1).map(x=>x.volume)):0;
 const activeMarket=inferAssetMarket(ticker,market,selectedMarketHint);
 const fullscreenPeriods=periodsForMarket(activeMarket);
 const currency=currencyForAsset(ticker,market,selectedMarketHint);
 const displayName=formatAssetTitle(ticker);
 const assetFullName=formatAssetFullName(ticker,market?.asset===ticker?market.assetName:undefined);
 const fmt=(value:number|undefined)=>value?`${currency} ${value.toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2})}`:"—";
 const patternTitle=analysis&&signals[1]?.score>0?signals[1].summary:"Sem padrão confirmado";
 const label=scoreLabel(score);
 const scoreExplanation=score>=20?"Convergência positiva, com risco controlado.":score<=-20?"Pressão vendedora predominante; evite antecipar reversão.":`${score>=10?"Sinais mistos com viés positivo.":score<=-10?"Sinais mistos com viés negativo.":"Sinais equilibrados."} ${scoreDistanceLabel(score)}`;
 const toneClass=score>=20?"tonePositive":score<=-20?"toneNegative":"toneNeutral";
 const radarItems=useMemo(()=>[...ranking.filter(item=>item.asset!=="MSTR").map(item=>({...item,available:true})),...assets.filter(asset=>asset!=="MSTR"&&!ranking.some(item=>item.asset===asset)).map(asset=>({asset,score:0,confidence:0,change:0,rsi:undefined,available:false}))],[ranking,assets]);
 const availablePeriods=periodOptions;
 const selectedRsi=multiRsi?.rows.find(row=>row.label===rsiLabelByPeriod[period]);
 const selectedRsiTone=!selectedRsi?"neutral":selectedRsi.value>=55?"high":selectedRsi.value<=45?"low":"neutral";
 const selectedRsiStatus=!selectedRsi?"AGUARDANDO":selectedRsi.value>=80?"SOBRECOMPRA":selectedRsi.value<=25?"SOBREVENDA":selectedRsi.value>=55?"ALTA":selectedRsi.value<=45?"BAIXA":"NEUTRO";
 const liveQuoteAge=liveQuote?.asset===ticker?Math.max(0,Math.floor((clock-liveQuote.updatedAt)/1000)):null,cryptoLive=!isYahooSource&&liveStatus==="live"&&!!livePrice&&liveQuoteAge!==null&&liveQuoteAge<=5,sourceLabel=isYahooSource?'YAHOO FINANCE':cryptoLive?'BINANCE • AO VIVO':liveStatus==="reconnecting"?'BINANCE • RECONECTANDO':'BINANCE',freshnessBase=freshnessLabel(market?.updatedAt,clock),freshness=isYahooSource?freshnessBase.replace('ÚLTIMA CONSULTA','DADO ATUALIZADO'):liveQuoteAge!==null?`${cryptoLive?"COTAÇÃO AO VIVO • STREAM CONECTADO":"ÚLTIMA COTAÇÃO AO VIVO"}`:freshnessBase;
 const aiMarketData=`Fonte: ${sourceLabel}. Preço atual: ${fmt(currentPrice)}. Variação no candle ${period}: ${change>=0?"+":""}${change.toFixed(2)}%. Termômetro: ${label} (${score>0?"+":""}${score}/100), confiança ${confidence}%. RSI: ${selectedRsi?selectedRsi.value.toFixed(1):"indisponível"} (${selectedRsiStatus}). Suporte: ${fmt(support)}. Resistência: ${fmt(resistance)}. Volume: ${volumeRatio?`${volumeRatio.toFixed(2)}× média`:"indisponível"}.`;
 return <GlobalAlertProvider livePrices={allLivePrices}>
 <main>
  <div className='marketFreshness'><span className='sourceStatus'><i/>{loading?'BUSCANDO MERCADO':marketError?'FONTE INDISPONÍVEL':sourceLabel}</span>{!loading&&market&&!cryptoLive&&<span className='freshness'>{freshness}</span>}<button type='button' onClick={retryMarket} disabled={loading} aria-label='Consultar dados novamente' title='Consultar dados novamente'>↻</button></div>
  <header><a className="brand" href="#inicio" onClick={event=>{event.preventDefault();window.scrollTo({top:0,behavior:"smooth"});}} aria-label="Voltar ao início do Termômetro" title="Voltar ao início"><b>T°</b><span>TERMÔMETRO<small>ANÁLISE DE MERCADO</small></span></a><nav aria-label="Menu principal"><button type="button" className="cardsNavButton" aria-haspopup="dialog" aria-controls="orbital-menu" aria-expanded={cardsMenuOpen} onClick={()=>setCardsMenuOpen(value=>!value)} onKeyDown={event=>{if(event.key==="ArrowDown"){event.preventDefault();setCardsMenuOpen(true)}}}>MENU <span aria-hidden="true">▾</span></button><a className="externalNav" href="https://estudebitcoin.pages.dev/" target="_blank" rel="noopener noreferrer">Estude <span aria-hidden="true">↗</span></a></nav></header>
  <OrbitalMenu open={cardsMenuOpen} items={cardNavItems} activeId={activeCard} onClose={()=>setCardsMenuOpen(false)} onSelect={item=>goToCard(item.id)}/>
  <section className="analysisDesk workspace" id="painel">
  <div className="analysisColumn analysisLeft">
    <div className="workspaceMain">
    <div className="deskTop">
      <div className="deskAsset"><button type="button" className="assetIcon assetAiButton" onClick={() => { if (window.parent !== window) { window.parent.postMessage({ type: "termometro:open-estudebitcoin-ai", asset: ticker, period, marketData: aiMarketData }, "https://estudebitcoin.pages.dev"); return; } setAiRunKey(Date.now()); window.setTimeout(() => document.getElementById("analista-digital")?.scrollIntoView({ behavior: "smooth", block: "start" }), 30); }} disabled={!analysis || loading || !currentPrice} aria-label="Abrir Analista Digital e gerar leitura">IA</button><div><span className="eyebrow assetEyebrow">ATIVO EM ANÁLISE</span><h1 className="assetName"><span className="assetTicker">{displayName}</span><small>/{currency}</small></h1></div></div>
      <div className={`deskQuote ${cryptoLive?"quoteLive":""}`}><span>{cryptoLive?"COTAÇÃO AO VIVO":"ÚLTIMO PREÇO"}</span><b className={change<0?"quoteDown":change>0?"quoteUp":""}>{currentPrice?currentPrice.toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2}):"—"}</b><small className={change<0?"down":""}>{analysis?`${change>=0?"+":""}${change.toFixed(2)}% no candle`:marketError||"Carregando..."}</small></div>
      <div className={`quickScale ${loading?"isLoading":""}`} role="img" aria-label={`Viés rápido: ${loading?"carregando":score}`}><div className="quickScaleHead"><span>VIÉS RÁPIDO</span><b>{loading?"CARREGANDO":`${score>0?"+":""}${score}`}</b></div><div className="quickScaleTrack"><i style={{left:loading?"50%":`${(score+100)/2}%`}}/></div><div className="quickScaleLabels"><span>-100<br/>Venda</span><span>0<br/>Neutro</span><span>+100<br/>Compra</span></div></div>
      <div className="desktopPeriodPrompt"><div className="desktopPeriodGuide"><div><span>ESCOLHA O PERÍODO</span><button type="button" onClick={()=>setShowPeriodHelp(value=>!value)} aria-expanded={showPeriodHelp} aria-label="Explicar períodos">i</button></div><small>O resultado muda conforme o período.</small>{showPeriodHelp&&<p>Períodos curtos reagem mais rápido e têm mais ruído. Períodos longos mostram tendências mais consistentes.</p>}</div><div className="periods">{availablePeriods.map(p=><button key={p} onClick={()=>changePeriod(p)} className={period===p?"active":""} aria-pressed={period===p} aria-label={`Consultar período ${p}`}>{p}</button>)}</div><PeriodScoreStrip periods={availablePeriods} scores={displayedPeriodScores} active={period}/>{periodFeedback&&<div className={`desktopPeriodFeedback ${periodFeedback.startsWith("✓")?"done":""}`} role="status" aria-live="polite">{periodFeedback}</div>}</div>
    </div>
    <div className='mobileTopPeriods'><span>PERÍODO DA ANÁLISE</span><div className='periods'>{availablePeriods.map(p=><button key={p} onClick={()=>changePeriod(p)} className={period===p?'active':''} aria-pressed={period===p} aria-label={`Consultar período ${p}`}>{p}</button>)}</div><PeriodScoreStrip periods={availablePeriods} scores={displayedPeriodScores} active={period}/>{periodFeedback&&<small role='status' aria-live='polite'>{periodFeedback}</small>}</div>
    <div className='mobilePeriodComparison'>{previousReading&&!loading&&<PeriodComparison previous={previousReading} current={{period,score}}/>}</div>
    {marketError&&<div className={'marketRecovery '+(usingCached?'cached':'failed')} role='alert'><div><b>{usingCached?'DADO SALVO':'NÃO FOI POSSÍVEL ATUALIZAR'}</b><span>{usingCached?'A fonte não respondeu. Exibindo o último dado salvo.':marketError}{usingCached&&market?.updatedAt?` Atualizado em ${new Date(market.updatedAt).toLocaleString('pt-BR')}.`:''}</span></div><button type='button' onClick={retryMarket} disabled={loading}>{loading?'Tentando…':'Tentar novamente'}</button></div>}
    <div className="desktopSearchRow">
    <form className="assetSearch" onSubmit={e=>{e.preventDefault();analyzeQuery()}}><label>BUSCAR ATIVO</label><div><span className="assetInputWrap"><input aria-label="Código do ativo" value={query} onChange={e=>setQuery(e.target.value.toUpperCase())} placeholder="BTC" type="search" enterKeyHint="search" autoCapitalize="characters" spellCheck={false} autoComplete="off" onKeyDown={e=>{if(e.key==="Enter"){e.preventDefault();analyzeQuery();e.currentTarget.blur()}}}/><button type="submit">Analisar</button></span><button type="button" className="includeButton" onClick={includeAsset}><span aria-hidden="true">+</span><span>Incluir</span></button></div></form>
    <div className={`rsiMirror ${selectedRsiTone}`} role="status" aria-live="polite"><span>RSI</span><b>{selectedRsi?selectedRsi.value.toLocaleString("pt-BR",{minimumFractionDigits:1,maximumFractionDigits:1}):"—"}</b><em>{selectedRsiStatus}</em></div>
    <div className='desktopPeriodComparison'>{previousReading&&!loading&&<PeriodComparison previous={previousReading} current={{period,score}}/>}</div>
    </div>
    <StockTickerBar onSelect={(symbol)=>selectAsset(symbol,"1D","STOCKS")} />
    <div id="radar-compra-venda" className="biasBoard"><div className="biasHead"><span>RADAR COMPRA × VENDA</span><button type="button" className="biasAiButton" onClick={() => { if (window.parent !== window) { window.parent.postMessage({ type: "termometro:open-estudebitcoin-ai", asset: ticker, period, marketData: aiMarketData }, "https://estudebitcoin.pages.dev"); return; } setAiRunKey(Date.now()); window.setTimeout(() => document.getElementById("analista-digital")?.scrollIntoView({ behavior: "smooth", block: "start" }), 30); }} aria-label={`Análise com IA para ${displayName}`} title={`Análise com IA: ${displayName}`}><span aria-hidden="true">✦</span> Análise com IA</button></div><div className="biasList">{radarItems.map((item)=>{const side=!item.available?"SEM DADOS":item.score>=20?"COMPRA":item.score<=-20?"VENDA":item.score>=10?"NEUTRO ↑":item.score<=-10?"NEUTRO ↓":"NEUTRO",sideTone=!item.available?"sem-dados":item.score>=20?"compra":item.score<=-20?"venda":item.score>=10?"neutro-alta":item.score<=-10?"neutro-baixa":"neutro",toneColor=!item.available?"#718079":item.score>=20?"#54b85a":item.score<=-20?"#e2555d":"#c39a45",ringDegrees=(Math.max(-100,Math.min(100,item.score))+100)*1.8;return <div key={item.asset} className={`biasItem ${sideTone} ${ticker===item.asset?"selected":""}`}><button type="button" className="biasSelect" onClick={()=>selectAsset(item.asset)} aria-pressed={ticker===item.asset}><span className="biasRsi">RSI=<b className={item.rsi===undefined?"neutral":item.rsi>=55?"high":item.rsi<=45?"low":"neutral"}>{item.rsi===undefined?"—":Math.round(item.rsi)}</b></span><span className="biasGauge" style={{background:`conic-gradient(from 180deg,${toneColor} ${ringDegrees}deg,#5a5f66 ${ringDegrees}deg 360deg)`}}><strong>{item.available?`${item.score>0?"+":""}${item.score}`:"—"}</strong><b>{displayAsset(item.asset)}</b></span><span className="biasSide">{side.replace(/[↑↓]/u,"")}<em>{side.includes("↑")?"↑":side.includes("↓")?"↓":""}</em></span></button>{!defaults.includes(item.asset)&&<button className="biasRemove" onClick={()=>removeAsset(item.asset)} aria-label={`Remover ${displayAsset(item.asset)}`} title={`Remover ${displayAsset(item.asset)}`}>×</button>}</div>})}</div><p>Viés técnico comparativo; não representa ordem de entrada.</p></div>
  </div>
    <div className="mobileChartPeriods" aria-label="Período do gráfico"><span>PERÍODO DO GRÁFICO</span><div className="periods">{availablePeriods.map(p=><button key={p} type="button" onClick={()=>changePeriod(p)} className={period===p?"active":""} aria-pressed={period===p} aria-label={`Consultar período ${p}`}>{p}</button>)}</div></div>
    <article className="card chart" id="grafico"><div className="cardTitle chartTitle"><div><span>ESTRUTURA DE PREÇO</span><b>{patternTitle}</b></div>{ticker==="BTC"&&nupl&&<NuplBar nupl={nupl}/>}<div className="chartPeriodSwitch" aria-label="Período do gráfico"><span>TIME FRAME</span><div>{availablePeriods.map(p=><button key={`chart-${p}`} type="button" onClick={()=>changePeriod(p)} className={period===p?"active":""} aria-pressed={period===p}>{p}</button>)}</div></div></div><PriceStructureChart asset={displayName} assetName={assetFullName} ticker={ticker} market={activeMarket} assets={assets} onSelectAsset={(next)=>selectAsset(next,resolvePeriodForMarket(period,inferAssetMarket(next)),null)} onSearchAsset={searchFromFullscreen} periods={fullscreenPeriods} onChangePeriod={changePeriod} candles={chartCandles} currentPrice={currentPrice ?? 0} currency={currency} loading={loading} errorMessage={marketError} period={period} resistance={alertLevels.resistance} support={alertLevels.support} atr={atrAbs}/><div className="chartFoot"><span><i className="dot candleUpDot"/>Alta: fechamento ≥ abertura</span><span><i className="dot candleDownDot"/>Baixa: fechamento &lt; abertura</span><span>Volume <b>{volumeRatio?`${volumeRatio.toFixed(2)}× média`:"—"}</b></span><span className="chartPurpose">Corpo: abertura–fechamento · Pavio: mínima–máxima · Níveis calculados com candles concluídos.</span></div></article>
  <AssetStrip items={radarItems} changes={quickChanges} ticker={ticker} onSelect={selectAsset} />
  <ConfluencePanel data={confluence} loading={loading} asset={displayName + "/" + currency} period={period} />
  <div id="radar-reversao" className="cardNavAnchor"><BtcRadarReversal currentPrice={allLivePrices.BTC} /></div>
  <article id="alertas" className="card alertPanelCard"><AlertPanel livePrices={allLivePrices} currentSymbol={`${ticker}USDT`} currentSupport={alertLevels.support} currentResistance={alertLevels.resistance} currentPeriod={period} currentPrice={currentPrice} currentAtr={atrAbs}/></article>
  <article className="card signals" id="regras"><div className="cardTitle signalsTitle"><div><span>RAIO-X DA NOTA</span><b>{signals.filter(signal=>!signal.context).length} sinais de nota + {signals.filter(signal=>signal.context).length} contextos</b></div><div className="signalsHeaderActions"><span className="sum">SOMA: <b>{score>0?"+":""}{score}</b></span><button type="button" className="signalsToggle" onClick={()=>setSignalsExpanded(value=>!value)} aria-expanded={signalsExpanded} aria-controls="signals-content">{signalsExpanded?"Recolher ▲":"Expandir ▼"}</button></div></div><div id="signals-content" className={`signalsBody${signalsExpanded?" expanded":""}`} aria-hidden={!signalsExpanded}><div className="signalList">{signals.map((signal,index)=><button type="button" key={signal.title} onClick={()=>setOpen(open===index?null:index)} className={open===index?"opened":""} aria-expanded={open===index}><span className={`sign ${signal.context?"context":signal.score===0?"zero":signal.score>0?"positive":"negative"}`}>{signal.context?"CTX":<>{signal.score>0?"+":""}{signal.score}</>}</span><span className="signalText"><b>{signal.title}</b><small>{signal.summary}</small>{open===index&&<em>{signal.detail}</em>}</span><span className={`group ${signal.context?"contextGroup":""}`}>{signal.group}</span><span className="chev" aria-hidden="true">›</span></button>)}</div></div></article>
  </div>
  <div className="analysisColumn analysisRight">
    <article id="termometro" className={`card thermo heroThermo thermoTone ${toneClass}`}><div className="mobilePeriods periodPrompt"><div className="periodGuide"><div><span>ESCOLHA O PERÍODO DA ANÁLISE</span><button type="button" onClick={()=>setShowPeriodHelp(value=>!value)} aria-expanded={showPeriodHelp} aria-label="Explicar períodos">i</button></div><small>O resultado muda conforme o período.</small>{showPeriodHelp&&<p>Períodos curtos reagem mais rápido e têm mais ruído. Períodos longos mostram tendências mais consistentes.</p>}</div><div className="periods">{availablePeriods.map(p=><button key={p} onClick={()=>changePeriod(p)} className={period===p?"active":""} aria-pressed={period===p} aria-label={`Consultar período ${p}`}>{p}</button>)}</div>{periodFeedback&&<div className={`periodFeedback ${periodFeedback.startsWith("✓")?"done":""}`} role="status" aria-live="polite">{periodFeedback}</div>}</div><Title kicker="TERMÔMETRO DO ATIVO" title={loading?`Carregando ${displayName}…`:`Leitura consolidada · ${displayName}`} extra={<button type="button" className="info" title="Regras fixas, sem IA" aria-label="Sobre as regras do Termômetro">i</button>}/><div className="scoreRing" style={{"--score":`${(score+100)*1.8}deg`} as React.CSSProperties}><div><b>{score>0?"+":""}{score}</b><span>DE 100</span><strong className="heroAsset">{ticker==="BTC"&&<i aria-hidden="true">₿</i>}{displayAsset(ticker)}</strong></div></div><span className={`heroRsi ${selectedRsiTone}`}>RSI = <b>{selectedRsi ? Math.round(selectedRsi.value) : "—"}</b></span><h3>{label}</h3><p>{scoreExplanation}</p><div className="scale"><div className="scaleTrack"><i style={{left:`${(score+100)/2}%`}}/></div><div><span>-100<br/>Venda</span><span>0<br/>Neutro</span><span>+100<br/>Compra</span></div></div><div className="confidence"><span>Concordância dos sinais</span><b>{confidence}%</b><div><i style={{width:`${confidence}%`}}/></div></div></article>
    {extreme&&<article className={`card extremeCard ${extreme.tone}`}><Title kicker="EXTREMO TÉCNICO" title={extreme.status} extra={<span className="extremePeriod">{period}</span>}/><div className="extremeBody"><p>{extreme.summary}</p><div className="extremeMetrics"><span><small>RSI WILDER</small><b>{extreme.rsi.toFixed(1)}</b></span><span><small>FORÇA ADX</small><b>{extreme.adx.toFixed(1)}</b></span><span><small>DISTÂNCIA</small><b>{extreme.atrDistance.toFixed(1)} ATR</b></span></div><div className="extremeContext"><span>{extreme.adx>=25?'TENDÊNCIA FORTE':'TENDÊNCIA FRACA'}</span><span>{extreme.divergence==='bullish'?'DIVERGÊNCIA DE ALTA':extreme.divergence==='bearish'?'DIVERGÊNCIA DE BAIXA':'SEM DIVERGÊNCIA'}</span></div><small className="extremeDetail">{extreme.detail}</small></div></article>}
    <RsiGeneralPanel asset={displayName} data={multiRsi} loading={multiRsiLoading}/>
    <AiAnalysisCard
      key={`${ticker}-${period}`}
      autoRunKey={aiRunKey}
      disabled={!analysis || loading || !currentPrice}
      payload={{
        asset: displayName,
        period,
        currentPrice: currentPrice ?? 0,
        score,
        confidence,
        change,
        support,
        resistance,
        entry,
        stop,
        target,
        volumeRatio,
        multiRsi: multiRsi ? { general: multiRsi.general, bullCount: multiRsi.bullCount, bearCount: multiRsi.bearCount, signal: multiRsi.signal } : null,
        signals: signals.map(({ title, summary, score: signalScore, group, context }) => ({ title, summary, score: signalScore, group, context })),
      }}
    />
    <FearGreedCard />
  </div>
</section>
  <section className="rsiProjetadoSection">
    <RsiProjetadoCard />
  </section>
  <footer><span><b>T°</b> TERMÔMETRO</span><p>Motor determinístico • Interpretação opcional assistida por IA - <span style={{color:"var(--red)"}}>NÃO É RECOMENDAÇÃO DE INVESTIMENTO</span>.</p><span data-goatcounter-total aria-label="Total de acessos">—</span><small>PILOTO v0.2</small></footer>
  <GlobalAlertRenderer currency={currency}/>
 </main>
 </GlobalAlertProvider>
}
type StripItem = BiasItem & { available: boolean };
function AssetStrip({items,changes,ticker,onSelect}:{items:StripItem[];changes:Record<string,number>;ticker:string;onSelect:(asset:string)=>void}){
  return <div className="biasBoard chartRadar"><div className="quickAssetList">{items.map(item=>{const change=changes[item.asset],tone=change===undefined?"flat":change>0?"up":"down";return <button type="button" key={item.asset} className={`quickAsset ${tone} ${ticker===item.asset?"selected":""}`} onClick={()=>onSelect(item.asset)} aria-pressed={ticker===item.asset} aria-label={`Analisar ${displayAsset(item.asset)} no gráfico`}><b>{displayAsset(item.asset)}</b><em>{change===undefined?"—":`${change.toLocaleString("pt-BR",{minimumFractionDigits:2,maximumFractionDigits:2})}%`}</em></button>})}</div></div>;
}
function PeriodComparison({previous,current}:{previous:{period:string;score:number};current:{period:string;score:number}}){const state=(score:number)=>score>=20?{label:'COMPRA',tone:'buy'}:score<=-20?{label:'VENDA',tone:'sell'}:score>=10?{label:'NEUTRO ↑',tone:'neutral'}:score<=-10?{label:'NEUTRO ↓',tone:'neutral'}:{label:'NEUTRO',tone:'neutral'},before=state(previous.score),after=state(current.score),signed=(score:number)=>`${score>0?'+':''}${score}`;return <div className='periodComparison' role='status' aria-live='polite'><span className={'periodState '+before.tone}><b>{before.label}</b><strong>{signed(previous.score)}</strong><small>{previous.period}</small></span><i aria-hidden='true'>→</i><span className={'periodState '+after.tone}><b>{after.label}</b><strong>{signed(current.score)}</strong><small>{current.period}</small></span></div>}
function RsiGeneralPanel({asset,data,loading}:{asset:string;data:MultiRsi|null;loading:boolean}){const status=(v:number)=>v>=80?"Sobrecompra":v<=25?"Sobrevenda":v>=55?"Alta":v<=45?"Baixa":"Neutro",tone=(v:number)=>v>=55?"high":v<=45?"low":"neutral",gauge=(v:number)=>"■".repeat(Math.round(v/10))+"□".repeat(10-Math.round(v/10)),rows=data?[...data.rows,{label:"GERAL",value:data.general,previous:data.previousGeneral}]:[];return <article id="rsi-geral" className="rsiGeneral card" aria-busy={loading}><div className="rsiTitle">{asset} <span>•</span> RSI GERAL PRO</div><div className="rsiGrid rsiHeader"><span>TF</span><span>RSI</span><span>LEITURA</span><span>DIR.</span></div>{loading?<div className="rsiEmpty">CALCULANDO 6 PERÍODOS…</div>:!data?<div className="rsiEmpty">DADOS MULTI-TEMPORAIS INDISPONÍVEIS</div>:<>{rows.map(row=><div className={`rsiGrid rsiRow ${row.label==="GERAL"?"general":""}`} key={row.label}><b>{row.label}</b><strong className={tone(row.value)}>{row.value.toFixed(1)}</strong><span className={tone(row.value)}>{status(row.value)}</span><i className={row.value>=row.previous?"up":"down"}>{row.value>=row.previous?"▲":"▼"}</i></div>)}<div className="rsiGrid consensus"><b>CONSENSO</b><strong>{data.bullCount}▲</strong><span>{Math.round(data.bullCount/data.rows.length*100)}% alta</span><i>{data.bearCount}▼</i></div><div className={`rsiSummary ${tone(data.general)}`}><b>SINAL</b><span>{data.signal}</span></div><div className={`rsiSummary force ${tone(data.general)}`}><b>FORÇA</b><span>{gauge(data.general)}  {data.general.toFixed(1)}</span></div><small>◉ DADOS DE MERCADO • atualização automática</small></>}</article>}export default function Home(){return <Termometro/>}
function Title({kicker,title,extra}:{kicker:string,title:string,extra?:React.ReactNode}){return <div className="cardTitle"><div><span>{kicker}</span><b>{title}</b></div>{extra}</div>}



