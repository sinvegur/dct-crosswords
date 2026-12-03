import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import data from '@/data/wrapped2026.json';

type Ranked = { name: string; count: number }[];

const nf = new Intl.NumberFormat('tr-TR');

function useInView<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || seen) return;
    if (typeof IntersectionObserver === 'undefined') {
      setSeen(true);
      return;
    }
    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setSeen(true);
          io.disconnect();
        }
      },
      { threshold: 0.35 },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

const reducedMotion = () =>
  typeof window !== 'undefined' &&
  window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Counts up from 0 once it scrolls into view. */
function CountUp({ value, duration = 1400 }: { value: number; duration?: number }) {
  const [ref, seen] = useInView<HTMLSpanElement>();
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (!seen) return;
    if (reducedMotion()) {
      setShown(value);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      setShown(Math.round(value * (1 - Math.pow(1 - t, 3))));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [seen, value, duration]);
  return (
    <span ref={ref} className="wrNum">
      {nf.format(shown)}
    </span>
  );
}

function Card({ tone, kicker, children }: { tone: string; kicker: string; children: ReactNode }) {
  const [ref, seen] = useInView<HTMLElement>();
  return (
    <section ref={ref} className={`wrCard wrTone-${tone} ${seen ? 'wrIn' : ''}`}>
      <div className="wrKicker">{kicker}</div>
      {children}
    </section>
  );
}

function Podium({ rows, unit }: { rows: Ranked; unit: string }) {
  return (
    <ol className="wrList">
      {rows.map((r, i) => (
        <li key={r.name}>
          <span className="wrRank">{i + 1}</span>
          <span className="wrName">{r.name}</span>
          <span className="wrCount">
            {r.count} {unit}
          </span>
        </li>
      ))}
    </ol>
  );
}

function Curve() {
  const pts = data.curve.filter((p) => p.medianMin != null) as {
    title: string;
    medianMin: number;
  }[];
  const max = Math.max(...pts.map((p) => p.medianMin));
  return (
    <div className="wrCurve" role="img" aria-label="Bulmaca başına ortanca çözüm süresi, yıl boyunca">
      {pts.map((p) => {
        const mark =
          p.title === data.hardest?.title ? 'hard' : p.title === data.easiest?.title ? 'easy' : '';
        return (
          <div
            key={p.title}
            className={`wrBar ${mark ? `wrBar-${mark}` : ''}`}
            style={{ height: `${(p.medianMin / max) * 100}%` }}
            title={`${p.title} — ${p.medianMin} dk`}
          />
        );
      })}
    </div>
  );
}

export function Wrapped2026Page() {
  const t = data.totals;
  return (
    <div className="wrPage" lang="tr">
      <header className="wrHero">
        <div className="wrHeroYear">2026</div>
        <h1 className="wrHeroTitle">DCT Crosswords yılın özeti</h1>
        <p className="wrHeroSub">Aşağı kaydır.</p>
      </header>

      <Card tone="yellow" kicker="Bu yıl">
        <div className="wrBig">
          <CountUp value={t.puzzles} />
          <span className="wrLabel">bulmaca yayınlandı</span>
        </div>
        <div className="wrBig">
          <CountUp value={t.solvers} />
          <span className="wrLabel">kişi çözdü</span>
        </div>
        <div className="wrBig">
          <CountUp value={t.solves} />
          <span className="wrLabel">kez bitirildi</span>
        </div>
        <div className="wrBig">
          <CountUp value={t.hours} />
          <span className="wrLabel">saat kafa yorduk</span>
        </div>
      </Card>

      <Card tone="blue" kicker="Kare kare">
        <div className="wrBig">
          <CountUp value={t.clues} />
          <span className="wrLabel">ipucu yazıldı</span>
        </div>
        <div className="wrBig">
          <CountUp value={t.letters} />
          <span className="wrLabel">harf dolduruldu</span>
        </div>
        <div className="wrBig">
          <CountUp value={t.blackSquares} />
          <span className="wrLabel">siyah kare</span>
        </div>
      </Card>

      <Card tone="ink" kicker="En sadıklar">
        <p className="wrLead">
          {data.loyal.of} bulmacanın {data.loyal.solved === data.loyal.of ? 'hepsini' : data.loyal.solved}{' '}
          çözenler:
        </p>
        <div className="wrNames">
          {data.loyal.names.map((n) => (
            <span key={n} className="wrChip">
              {n}
            </span>
          ))}
        </div>
      </Card>

      <Card tone="orange" kicker="En çok birinci">
        <p className="wrLead">Liderlik tablosunun zirvesine en çok çıkanlar.</p>
        <Podium rows={data.wins} unit="birincilik" />
      </Card>

      <Card tone="paper" kicker="İlk 10 müdavimi">
        <p className="wrLead">En çok ilk 10'a girenler.</p>
        <Podium rows={data.top10} unit="kez" />
      </Card>

      <Card tone="yellow" kicker="İlk bitirenler">
        <p className="wrLead">Bulmaca yayınlanınca bitiş çizgisine ilk varanlar.</p>
        <Podium rows={data.firstFinish} unit="kez ilk" />
      </Card>

      {data.closest ? (
        <Card tone="blue" kicker="Kafa kafaya">
          <p className="wrLead">
            <strong>{data.closest.title}</strong> bulmacasında birinciyle ikinci arasındaki fark:
          </p>
          <div className="wrBig">
            <span className="wrNum">{Math.round(data.closest.gapMs / 1000)}</span>
            <span className="wrLabel">saniye</span>
          </div>
          <p className="wrLead">
            🥇 {data.closest.winner} · 🥈 {data.closest.runnerUp}
          </p>
        </Card>
      ) : null}

      <Card tone="paper" kicker="En çok çözülen">
        <div className="wrFeature">{data.mostSolved.title}</div>
        <p className="wrLead">{data.mostSolved.solvers} kişi bitirdi.</p>
      </Card>

      <Card tone="ink" kicker="En zor / en kolay">
        <div className="wrPair">
          <div>
            <div className="wrPairTag">En zor</div>
            <div className="wrFeature">{data.hardest?.title}</div>
            <p className="wrLead">ortanca {data.hardest?.medianMin} dk</p>
          </div>
          <div>
            <div className="wrPairTag">En kolay</div>
            <div className="wrFeature">{data.easiest?.title}</div>
            <p className="wrLead">ortanca {data.easiest?.medianMin} dk</p>
          </div>
        </div>
        <Curve />
        <p className="wrNote">Her çubuk bir bulmaca, soldan sağa yayın sırasıyla. Yükseklik: ortanca çözüm süresi.</p>
      </Card>

      <Card tone="paper" kicker="En uzun cevaplar">
        <p className="wrLead">Bir satırı baştan sona dolduran 15 harflik cevaplar.</p>
        <div className="wrStrips">
          {data.trivia.fullLength.map((a, i) => (
            <div key={`${a.answer}-${i}`} className="wrStrip">
              <div className="wrStripRow" aria-label={a.answer}>
                {[...a.answer].map((ch, j) => (
                  <span key={j} className="wrStripCell" aria-hidden>
                    {ch}
                  </span>
                ))}
              </div>
              <div className="wrStripTitle">{a.title}</div>
            </div>
          ))}
        </div>
      </Card>

      <Card tone="yellow" kicker="Yine mi sen?">
        <p className="wrLead">En az üç farklı bulmacada karşımıza çıkan cevaplar.</p>
        <div className="wrFavs">
          {data.trivia.favourites.map((f) => (
            <span key={f.answer} className="wrFav">
              <span className="wrFavWord">{f.answer}</span>
              <span className="wrFavCount">×{f.puzzles}</span>
            </span>
          ))}
        </div>
      </Card>

      <footer className="wrOutro">
        <p>2027'de görüşmek üzere.</p>
        <Link className="btn btnPrimary" to="/puzzles">
          Bütün bulmacalar
        </Link>
      </footer>
    </div>
  );
}
