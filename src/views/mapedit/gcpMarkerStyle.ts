import { Icon, Style } from 'ol/style';
import { GCP_LABEL_FONT, gcpMarkerSvg, svgDataUrl } from '../../utils/mapLegend';

export const labelFontStyle = GCP_LABEL_FONT;

export const getTextWidth = ( _text: string | number, _fontStyle: string ) => {
  const canvas = document.createElement( "canvas" );
  const context = canvas.getContext( "2d" );
  if (!context) return 0;
  context.font = _fontStyle;
  const metrics = context.measureText( String(_text) );
  return metrics.width;
}

/**
 * 対応点の吹き出しの Style。ラベル（番号）と色ごとに 1 つを使い回す（貼り付けのたびに全部の印を作り直しても、
 * SVG と Icon を点の数だけ作り直さない。同じ Style は同じ画像として 1 回だけ読み込まれる）
 */
const gcpMarkerStyleCache = new Map<string, Style>();
export const gcpMarkerStyle = (label: string, fill: string): Style => {
    const key = `${label}\u0000${fill}`;
    let style = gcpMarkerStyleCache.get(key);
    if (!style) {
        if (gcpMarkerStyleCache.size > 4000) gcpMarkerStyleCache.clear();
        style = new Style({
            image: new Icon({ src: svgDataUrl(gcpMarkerSvg(label, getTextWidth(label, labelFontStyle) + 10, fill)), anchor: [0.5, 1] }),
        });
        gcpMarkerStyleCache.set(key, style);
    }
    return style;
};
