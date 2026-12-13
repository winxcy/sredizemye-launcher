import { memo } from 'react';
import './forest.css';

// The ridge, the lookout and the valley use the same two-pixel grid.
function Pines({ trees, color }: { trees: [number, number, number][]; color: string }) {
  return (
    <g fill={color}>
      {trees.map(([x, y, scale]) => (
        <use key={x} href="#pine" transform={`translate(${x} ${y}) scale(${scale})`} />
      ))}
    </g>
  );
}

export const Snowfall = memo(function Snowfall() {
  // Fixed positions keep the snow still across progress and ping updates.
  return (
    <div className="snowfall" aria-hidden="true">
      {[7, 14, 22, 33, 38, 46, 52, 56, 63, 69, 73, 78, 84, 87, 94, 97].map((x, i) => (
        <i
          key={x}
          style={{ left: x + '%', animationDelay: -((i * 7) % 17) + 's', animationDuration: 13 + (i % 6) + 's' }}
        />
      ))}
    </div>
  );
});

// Shared by the landscape, the launcher button and the profile illustration.
export const ForestSymbols = memo(function ForestSymbols() {
  return (
    <svg width="0" height="0" aria-hidden="true" className="absolute" focusable="false">
        <defs>
          <g id="pine">
            <path d="M-1 0h2v5h2v4h2v3h-2v3h2v3h2v4h-3v3h2v3h2v3h2v3h-3v-1h-3v1h-3v7h-2v-7h-3v-1h-3v1h-3v-3h2v-3h2v-3h2v-3h-3v-4h2v-3h2v-3h-2v-3h2v-4h2z" />
            <path
              fill="var(--ice)"
              opacity=".15"
              d="M-1 4h2v2h-2zM-3 8h2v2h-2zM-5 16h3v2h-3zM-7 19h3v2h-3zM1 14h2v2h-2zM3 17h2v2h-2zM4 26h2v2h-2zM6 29h2v2h-2zM-6 26h3v2h-3zM-9 30h3v2h-3z"
            />
          </g>
          <radialGradient id="firelight">
            <stop stopColor="#ffce77" stopOpacity=".93" />
            <stop offset=".3" stopColor="#ff9f3c" stopOpacity=".52" />
            <stop offset="1" stopColor="#ff902d" stopOpacity="0" />
          </radialGradient>
          <radialGradient id="footprint">
            <stop stopColor="#040e10" stopOpacity=".9" />
            <stop offset="1" stopColor="#040e10" stopOpacity="0" />
          </radialGradient>
          <g id="ridge">
            <path
              fill="var(--ridge)"
              d="M0 52V26h10v-6h8v-6h6V8h6V2h8v6h6v8h6v6h8v-6h6v-6h8v6h6v6h8v6h6v6h10v18z"
            />
            <path
              fill="var(--ice)"
              opacity=".63"
              d="M10 20h8v-6h6V8h6V2h8v6h6v8h-6v-5h-5v5h-7v5h-8v4h-8zM58 16h6v-6h8v6h6v6h-6v-4h-6v3h-8z"
            />
            <path
              fill="var(--deep)"
              opacity=".28"
              d="M38 8h6v8h6v6h8v6h6v6h8v6H39v-9h-6V16h5zM72 16h6v6h8v6h6v6h-8v-4H72z"
            />
          </g>
          <path id="glint" d="M-1-3h2v2h2v2h-2v2h-2v-2h-2v-2h2z" />
        </defs>
    </svg>
  );
});

export const SkinLandscape = memo(function SkinLandscape() {
  return (
    <div aria-hidden="true" className="skin-landscape">
      <svg viewBox="0 0 200 246" shapeRendering="crispEdges" focusable="false">

        <g className="stars" fill="#ffe5ae">
          <use href="#glint" x="30" y="66" className="twinkle" />
          <use href="#glint" x="162" y="35" />
          <path d="M19 24h2v2h-2zM47 43h2v2h-2zM143 70h2v2h-2zM182 84h2v2h-2zM65 17h2v2h-2z" />
        </g>
        <g opacity=".41">
          <Pines
            color="var(--deep)"
            trees={[
              [0, 36, 4],
              [26, 64, 3],
              [52, 92, 2.5],
              [144, 79, 3],
              [170, 56, 3.5],
              [197, 30, 4],
            ]}
          />
        </g>
        <path fill="var(--wood)" opacity=".57" d="M0 148h18v6h16v8h28v8h54v-6h34v-8h20v-8h16v-8h14v76H0z" />
        <Pines
          color="var(--wood)"
          trees={[
            [6, 71, 3],
            [28, 102, 2.2],
            [49, 126, 1.8],
            [68, 155, 1],
            [139, 141, 1.5],
            [156, 106, 2.5],
            [181, 86, 2.7],
            [197, 61, 3],
          ]}
        />
        <path fill="var(--wood)" d="M0 162h36v10h31v5h64v-6h31v-8h38v45H0z" />
        <Pines
          color="var(--deep)"
          trees={[
            [0, 90, 3.3],
            [24, 143, 1.6],
            [46, 157, 1.2],
            [135, 159, 1.1],
            [181, 134, 1.8],
            [200, 110, 2.9],
          ]}
        />
        {/* Snow shelf, broken rock and the shadow directly under the boots. */}
        <path fill="var(--bank)" d="M0 186h200v60H0z" />
        <path
          fill="var(--wood)"
          d="M0 188h38v11h16v14h32v8H58v9H36v-14H16v-6H0zM114 206h32v-6h38v-10h16v27h-24v10h-22v-7h-24v-6h-16z"
        />
        <path fill="var(--ridge)" d="M0 183h30v6h38v5h65v-5h41v-5h26v13h-23v6h-25v5h-22v5H66v-4H43v-4H21v-6H0z" />
        <path
          fill="var(--ice)"
          opacity=".78"
          d="M0 182h30v6h38v4h65v-5h41v-5h26v8h-16v4h-22v4h-19v5h-20v3H72v-3H49v-5H30v-4H14v-4H0z"
        />
        <path
          fill="var(--ice)"
          opacity=".47"
          d="M0 193h12v4H0zM34 203h12v4H34zM55 211h6v6h-6zM140 210h10v4h-10zM158 201h19v4h-19zM183 195h17v4h-17z"
        />
        <path
          fill="var(--deep)"
          d="M21 188v-6h-4v-4h6v5h3v-9h3v9h4v-5h4v5h-3v5zM40 192v-5h-3v-3h5v4h3v-7h3v11zM181 192v-7h-4v-3h6v4h2v-10h3v8h4v-3h3v5h-5v6z"
        />
        <ellipse cx="100" cy="198" rx="44" ry="8" fill="url(#footprint)" />
        {/* Timber bracket and a suspended copper lantern. */}
        <path
          fill="#261f1e"
          d="M167 190v-44h-18v-6h18v-5h7v5h5v6h-5v44zM153 146h2v10h-2zM161 146h6v8h-3v-4h-3z"
        />
        <path fill="#846045" d="M167 146h2v43h-2zM149 144h20v2h-20zM164 148h3v5h-3z" />
        <path fill="var(--ice)" d="M148 138h19v-5h7v5h5v3h-31z" />
        <ellipse className="lamp-pool" cx="154" cy="192" rx="27" ry="8" fill="url(#firelight)" />
        <path fill="#37241d" d="M148 156h3v-3h6v3h3v16h-12z" />
        <g className="lamp-halo">
          <circle cx="154" cy="164" r="29" fill="url(#firelight)" />
        </g>
        <path fill="#ffad46" d="M149 158h10v11h-10z" />
        <path fill="#fff4bb" d="M151 160h6v7h-6z" />
      </svg>
      <Snowfall />
    </div>
  );
});

// This slot gives up its space to seasons and navigation in compact windows.
export const ForestVignette = memo(function ForestVignette() {
  return (
    <div aria-hidden="true" className="forest-slot">
      <div className="valley">
        <div className="valley-stars" />
        <svg viewBox="0 0 200 214" shapeRendering="crispEdges" focusable="false">
          <g className="stars" fill="#ffedcf">
            <use href="#glint" x="52" y="60" />
            <use href="#glint" className="twinkle" x="147" y="33" />
            <path d="M19 75h2v2h-2zM33 36h2v2h-2zM80 42h2v2h-2zM124 57h2v2h-2zM166 68h2v2h-2zM177 24h2v2h-2zM97 21h2v2h-2z" />
          </g>
          <circle cx="123" cy="90" r="47" fill="url(#firelight)" className="sunlight" />
          <path fill="var(--disc)" d="M117 79h12v3h4v4h2v10h-3v4h-4v2h-11v-3h-4v-4h-2V85h3v-3h3z" />
          <g fill="var(--ice)" opacity=".34" className="clouds">
            <path d="M76 93h19v-3h16v3h17v2H76zM132 76h13v-3h10v-3h17v4h20v3h-60zM0 84h12v-3h18v3h17v2H0z" />
          </g>
          <use href="#ridge" transform="translate(15 92) scale(1.3 1.1)" opacity=".83" />
          <use href="#ridge" transform="translate(206 88) scale(-1.55 1.15)" />
          <path
            fill="var(--wood)"
            d="M0 97h16v10h16v8h12v5h18v4h14v4h25v6h16v-6h16v-4h12v-6h22v-8h16v-9h17v51H0z"
          />
          {/* A distant watchtower echoes the battlements on the main screen. */}
          <g fill="var(--wood)">
            <path d="M53 123V98h-2v-8h4v4h4v-4h4v4h4v-4h4v8h-2v26zM60 90V74h2v16z" />
            <path fill="#ae5651" d="M62 75h9v2h7v5h-7v-2h-9z" />
            <path fill="#ffce83" d="M57 102h2v4h-2zM63 102h2v4h-2z" />
            <path fill="var(--ice)" opacity=".37" d="M51 90h4v2h-4zM59 90h4v2h-4zM67 90h4v2h-4zM53 98h16v2H53z" />
          </g>
          <Pines
            color="var(--wood)"
            trees={[
              [12, 84, 1.8],
              [40, 96, 1.3],
              [78, 110, 1],
              [88, 115, 0.7],
              [153, 99, 1.4],
              [174, 83, 1.9],
              [193, 66, 2.1],
            ]}
          />
          <path fill="var(--ridge)" d="M0 140h200v74H0z" />
          <path
            fill="var(--ice)"
            opacity=".52"
            d="M71 142h47v2H71zM57 148h46v2H57zM82 153h28v2H82zM94 159h20v2H94zM57 168h49v2H57zM91 173h28v2H91z"
          />
          <path
            className="ripples"
            fill="var(--disc)"
            d="M109 144h13v2h-13zM101 148h17v2h-17zM107 153h10v2h-10zM95 163h11v2H95zM79 166h18v2H79zM81 173h8v2h-8z"
          />
          <Pines
            color="var(--deep)"
            trees={[
              [4, 52, 2.9],
              [24, 90, 1.6],
              [47, 115, 1.1],
              [68, 124, 0.8],
              [139, 119, 1],
              [162, 107, 1.4],
              [180, 88, 2],
              [199, 46, 3.3],
            ]}
          />
          <path
            fill="var(--deep)"
            d="M0 124h29v10h15v5h21v5h19v4H61v5H0zM200 122h-26v11h-15v6h-28v6h-10v6h-12v4h15v3h20v5h56z"
          />
          <path
            fill="var(--ice)"
            opacity=".78"
            d="M111 153h9v-3h57v-4h18v6h-18v4h-47v-1h-19zM0 150h36v4h16v3h19v4h-26v-3H0z"
          />
          <path fill="var(--bank)" d="M0 156h40v4h19v3h19v4H62v5h-9v8h46v-7h15v-5h14v-5h15v-5h30v-5h27v61H0z" />
          <g fill="#efe5dc" opacity=".55">
            <path className="hearth-smoke" d="M149 121h4v4h-4z" />
            <path className="hearth-smoke" d="M149 121h4v4h-4z" />
          </g>
          <path fill="#432c25" d="M124 138h35v14h-35zM148 123h6v13h-6z" />
          <path fill="#62422f" d="M125 139h16v12h-16zM128 136h10v3h-10zM131 133h4v3h-4z" />
          <path
            fill="#241e20"
            d="M120 139h3v-3h3v-3h3v-3h23v3h3v3h3v3h5v3h-21v-3h-3v-3h-3v-3h-6v3h-3v3h-3v3h-4z"
          />
          <path
            fill="var(--ice)"
            d="M120 137h3v-3h3v-3h3v-3h19v2h-19v3h-3v3h-3v3h-3zM154 131h3v3h-3zM158 137h5v2h-5z"
          />
          <path fill="#ffce73" d="M128 142h3v6h-3zM133 142h3v6h-3zM146 143h3v5h-3zM151 143h3v5h-3z" />
          <g className="lamp-halo">
            <ellipse fill="url(#firelight)" cx="132" cy="145" rx="18" ry="16" />
            <ellipse fill="url(#firelight)" cx="150" cy="145" rx="13" ry="11" />
          </g>
          <Pines
            color="var(--bank)"
            trees={[
              [9, 94, 2.2],
              [31, 128, 1.1],
              [172, 129, 1.1],
              [194, 95, 2.3],
            ]}
          />
          {/* A fox sits on the opposite bank. Its ears perk up on approach. */}
          <g transform="translate(49 154)">
            <g className="fox-tail">
              <path fill="#bd693a" d="M-6-6h-6v-2h-6v6h4v2h10z" />
              <path fill="#ffddb0" d="M-20-10h6v6h-4v-2h-2z" />
            </g>
            <path fill="#c47039" d="M-8-10h10v10h-12v-6h2z" />
            <path fill="#412824" d="M-4-2h2v2h-2zM0-2h2v2H0z" />
            <g className="fox-head">
              <path fill="#e88a47" d="M-6-18h3v4h5v-4h3v8h4v3H5v2H-5v-5h-1z" />
              <path fill="#ffdfb3" d="M-4-9h4v2h8v2H-2v3h-2z" />
              <path fill="#231e1e" d="M1-12h2v2H1zM7-10h3v2H7z" />
            </g>
          </g>
          <path fill="var(--ridge)" d="M53 180h46v5H87v4H67v5h21v4H39v-5h12v-5h9v-4h-7z" />
          <path fill="var(--ice)" opacity=".7" d="M62 182h23v2H62zM56 190h8v2h-8zM49 194h21v2H49z" />
        </svg>
      </div>
    </div>
  );
});

// Only occupy empty sky between notices and the wordmark.
export const Airship = memo(function Airship() {
  return (
    <div className="open-sky" aria-hidden="true">
      <svg viewBox="0 0 108 62" shapeRendering="crispEdges" focusable="false">
        <g fill="var(--hull)">
          <path d="M29 26h2v6h2v6h2v5h-2v-5h-2v-6h-2zM48 29h2v15h-2zM65 30h2v12h-2zM83 24h2v6h-2v6h-2v6h-2v-6h2v-6h2z" />
          <path d="M22 13h-8V9H9V6H1v9h4v6h10v2H6v5H1v8h8v-3h5v-4h10z" />
          <path d="M13 14h5v-4h7V7h9V4h13V2h24v2h10v3h7v3h6v4h4v4h3v8h-4v4h-6v3H80v2H35v-2H25v-3h-5v-3h-5v-4h-4v-6h2z" />
          <path fill="var(--ice)" opacity=".28" d="M18 14h7v-4h9V7h13V5h24v2h10v3h7v3h6v3h-8v-2H33v2H18z" />
          <path fill="#090f19" opacity=".5" d="M15 22h5v2h72v-2h8v4h-4v4h-6v3H79v2H35v-2H25v-3h-5v-3h-5z" />
          <path d="M30 9h3v23h-3zM45 5h3v28h-3zM64 5h3v28h-3zM80 7h3v25h-3zM12 46h11v-2h8v-3h5v-4h5v4h20v-4h12v4h10v-3h4v6h-4v4h-5v4H69v3H42v-3h-9v-3H21v-1h-7z" />
          <path className="airship-propeller" d="M10 40h3v14h-3z" />
          <path
            fill="#ffd48d"
            d="M40 44h3v3h-3zM46 44h3v3h-3zM53 44h3v3h-3zM67 40h6v3h-6zM76 45h3v2h-3zM24 49h2v2h-2z"
          />
          <ellipse fill="url(#firelight)" cx="70" cy="42" rx="10" ry="9" />
        </g>
      </svg>
    </div>
  );
});

// A low treeline anchors the controls to the foot of the fortress.
export const Foothills = memo(function Foothills() {
  return (
    <svg
      viewBox="0 0 480 100"
      aria-hidden="true"
      className="foothills"
      shapeRendering="crispEdges"
      focusable="false"
    >
      <g opacity=".52">
        <Pines
          color="var(--wood)"
          trees={[
            [21, 41, 1.9],
            [48, 59, 1.3],
            [69, 46, 1.6],
            [85, 60, 1.4],
            [119, 70, 1],
            [136, 66, 1.1],
            [159, 75, 0.9],
            [184, 62, 1.3],
            [204, 74, 1],
            [235, 53, 1.6],
            [252, 65, 1.4],
            [268, 60, 1.4],
            [291, 38, 2],
            [324, 56, 1.5],
            [342, 60, 1.5],
            [362, 45, 2],
            [397, 40, 2],
            [426, 56, 1.8],
            [448, 24, 2.5],
            [476, 10, 2.7],
          ]}
        />
      </g>
      <Pines
        color="var(--bank)"
        trees={[
          [41, 52, 1.7],
          [60, 72, 1],
          [96, 58, 1.6],
          [113, 74, 1],
          [168, 65, 1.3],
          [212, 74, 1],
          [250, 49, 1.8],
          [275, 64, 1.4],
          [307, 35, 2.2],
          [338, 58, 1.5],
          [361, 72, 1],
          [381, 46, 2],
          [415, 32, 2.4],
          [444, 55, 1.5],
          [476, 5, 3.2],
        ]}
      />
    </svg>
  );
});

export const ButtonPines = memo(function ButtonPines() {
  return (
    <span className="button-pines" aria-hidden="true">
      <svg width="48" height="48" shapeRendering="crispEdges" focusable="false">
        <Pines
          color="currentColor"
          trees={[
            [2, 4, 1.5],
            [18, 19, 0.95],
            [30, 30, 0.62],
          ]}
        />
      </svg>
      <svg width="48" height="48" shapeRendering="crispEdges" focusable="false">
        <Pines
          color="currentColor"
          trees={[
            [8, 31, 0.6],
            [23, 20, 0.93],
            [43, 8, 1.4],
          ]}
        />
      </svg>
    </span>
  );
});
