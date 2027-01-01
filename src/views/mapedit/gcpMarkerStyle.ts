import { Icon, Style } from 'ol/style';
import { GCP_LABEL_FONT, gcpMarkerImage } from '../../utils/mapLegend';

export const labelFontStyle = GCP_LABEL_FONT;

const getTextWidth = ( _text: string | number, _fontStyle: string ) => {
  const canvas = document.createElement( "canvas" );
  const context = canvas.getContext( "2d" );
  if (!context) return 0;
  context.font = _fontStyle;
  const metrics = context.measureText( String(_text) );
  return metrics.width;
}

/**
 * 対応点の吹き出しの Style。ラベル（番号）と色ごとに 1 つを使い回す（貼り付けのたびに全部の印を作り直しても、
 * 印の絵と Icon を点の数だけ作り直さない）。絵は canvas で、画面の倍率が変わると別の絵になるので、絵を鍵にする
 */
const gcpMarkerStyles = new WeakMap<HTMLCanvasElement, Style>();
export const gcpMarkerStyle = (label: string, fill: string): Style => {
    const { image, scale } = gcpMarkerImage(label, fill, (text) => getTextWidth(text, labelFontStyle));
    let style = gcpMarkerStyles.get(image);
    if (!style) {
        style = new Style({ image: new Icon({ img: image, scale, anchor: [0.5, 1] }) });
        gcpMarkerStyles.set(image, style);
    }
    return style;
};
