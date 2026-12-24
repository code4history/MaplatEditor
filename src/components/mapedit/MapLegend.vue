<template>
  <!-- 地図の凡例（情報。ui-map-overlay-proposal §4.2: 左下・色の見本と名前）。普段は「凡例」の札だけを出し、
       押すと札の上に開く。クリックでも Enter・Space でも開け、Esc で閉じて札へフォーカスを戻す。 -->
  <div class="map-legend" :data-testid="`map-tin-legend-${side}`" @keydown.esc="onEscape">
    <div v-if="open" :id="panelId" class="map-legend__panel" :data-testid="`map-legend-panel-${side}`">
      <div class="map-legend__group">
        <div class="map-legend__group-title">{{ t('mapedit.legend_group_user') }}</div>
        <div class="map-legend__item" data-legend-item="gcp">
          <span class="map-legend__swatch"><img :src="gcpSwatch" alt="" /></span>
          <span>{{ t('mapedit.legend_gcp') }}<span class="map-legend__hint" data-legend-hint="drag">{{ t('mapedit.legend_hint_drag') }}</span></span>
        </div>
        <div class="map-legend__item" data-legend-item="gcp-selected">
          <span class="map-legend__swatch"><img :src="gcpSelectedSwatch" alt="" /></span>
          <span>{{ t('mapedit.legend_gcp_selected') }}</span>
        </div>
        <div class="map-legend__item" data-legend-item="bend-point">
          <span class="map-legend__swatch">
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="10" cy="10" :r="bendHalo.outerRadius" fill="#ffffff" :stroke="bendHalo.outerStroke" stroke-width="1" />
              <circle cx="10" cy="10" :r="BEND_POINT_RADIUS" :fill="BEND_POINT_COLOR" />
            </svg>
          </span>
          <span>{{ t('mapedit.legend_bend_point') }}<span class="map-legend__hint" data-legend-hint="drag">{{ t('mapedit.legend_hint_drag') }}</span></span>
        </div>
        <div class="map-legend__item" data-legend-item="corresponding-line">
          <span class="map-legend__swatch">
            <svg width="22" height="20" viewBox="0 0 22 20" aria-hidden="true">
              <line v-for="(layer, i) in correspondingLine" :key="i" x1="2" y1="10" x2="20" y2="10"
                :stroke="layer.color" :stroke-width="layer.width" stroke-linecap="round" />
            </svg>
          </span>
          <span>{{ t('mapedit.legend_corresponding_line') }}<span class="map-legend__hint" data-legend-hint="drag">{{ t('mapedit.legend_hint_drag_line') }}</span></span>
        </div>
        <!-- 地図の外形は紙の面（左の地図）にだけ描く -->
        <div v-if="side === 'illst'" class="map-legend__item" data-legend-item="map-outline">
          <span class="map-legend__swatch">
            <svg width="22" height="20" viewBox="0 0 22 20" aria-hidden="true">
              <line v-for="(layer, i) in mapOutline" :key="i" x1="1" y1="10" x2="21" y2="10"
                :stroke="layer.color" :stroke-width="layer.width" :stroke-dasharray="layer.dash" />
            </svg>
          </span>
          <span>{{ t('mapedit.legend_map_outline') }}<span class="map-legend__hint" data-legend-hint="drag">{{ t('mapedit.legend_hint_drag_sublayer') }}</span></span>
        </div>
        <div class="map-legend__item" data-legend-item="home-position">
          <span class="map-legend__swatch"><img :src="homeSwatch" alt="" /></span>{{ t('mapedit.legend_home_position') }}
        </div>
        <div class="map-legend__item" data-legend-item="transform-test-point">
          <span class="map-legend__swatch"><img :src="testPinSwatch" alt="" /></span>{{ t('mapedit.legend_transform_test_point') }}
        </div>
      </div>
      <div v-if="showTin" class="map-legend__group">
        <div class="map-legend__group-title">{{ t('mapedit.legend_group_system') }}</div>
        <div class="map-legend__item" data-legend-item="tin-edge">
          <span class="map-legend__swatch">
            <svg width="22" height="20" viewBox="0 0 22 20" aria-hidden="true">
              <polygon points="2,17 11,3 20,17" :fill="TIN_FACE_FILL" stroke="none" />
              <polyline v-for="(layer, i) in tinEdge" :key="i" points="2,17 11,3 20,17 2,17" fill="none"
                :stroke="layer.color" :stroke-width="layer.width" stroke-linejoin="round" />
            </svg>
          </span>{{ t('mapedit.legend_tin_edge') }}
        </div>
        <div class="map-legend__item" data-legend-item="proportional-point">
          <span class="map-legend__swatch">
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
              <circle cx="10" cy="10" :r="PROPORTIONAL_POINT_RADIUS" fill="#ffffff" :stroke="TIN_DECOR_COLOR" :stroke-width="PROPORTIONAL_POINT_STROKE" />
            </svg>
          </span>{{ t('mapedit.tin_proportional_point') }}
        </div>
        <div class="map-legend__item" data-legend-item="supplement-point">
          <span class="map-legend__swatch">
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
              <polygon :points="diamond(SUPPLEMENT_POINT_RADIUS)" :fill="SUPPLEMENT_POINT_COLOR" stroke="#ffffff" stroke-width="2" />
            </svg>
          </span>{{ t('mapedit.tin_supplement_point') }}
        </div>
        <div class="map-legend__item" data-legend-item="auxiliary-vertex">
          <span class="map-legend__swatch">
            <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
              <polygon :points="square(TIN_AUXILIARY_VERTEX_RADIUS)" :fill="TIN_DECOR_COLOR" stroke="#ffffff" stroke-width="1" />
            </svg>
          </span>{{ t('mapedit.tin_auxiliary_vertex') }}
        </div>
        <div class="map-legend__item" data-legend-item="extrapolation-quadrilateral">
          <span class="map-legend__swatch">
            <svg width="22" height="20" viewBox="0 0 22 20" aria-hidden="true">
              <line x1="1" y1="10" x2="21" y2="10" :stroke="TIN_DECOR_COLOR" :stroke-width="TIN_QUADRILATERAL_WIDTH"
                :stroke-dasharray="TIN_QUADRILATERAL_DASH.join(' ')" />
            </svg>
          </span>{{ t('mapedit.tin_extrapolation_quadrilateral') }}
        </div>
      </div>
    </div>
    <button
      ref="toggleRef"
      type="button"
      class="btn map-tool map-legend__toggle"
      :data-testid="`map-legend-toggle-${side}`"
      :aria-expanded="open ? 'true' : 'false'"
      :aria-controls="panelId"
      :aria-label="t(open ? 'mapedit.legend_close' : 'mapedit.legend_open')"
      :title="t(open ? 'mapedit.legend_close' : 'mapedit.legend_open')"
      @click="emit('update:open', !open)"
    >
      <i class="bi" :class="open ? 'bi-chevron-down' : 'bi-chevron-up'" aria-hidden="true"></i>
      <span>{{ t('mapedit.tin_legend_title') }}</span>
    </button>
  </div>
</template>

<script setup lang="ts">
import { ref } from 'vue';
import { useTranslation } from 'i18next-vue';
import {
  BEND_POINT_COLOR, BEND_POINT_RADIUS, CORRESPONDING_LINE_COLOR, CORRESPONDING_LINE_WIDTH, GCP_LABEL_FONT, GCP_SELECTED_FILL,
  HOME_MARKER_SVG, PROPORTIONAL_POINT_RADIUS, PROPORTIONAL_POINT_STROKE, SUPPLEMENT_POINT_COLOR,
  SUPPLEMENT_POINT_RADIUS, TIN_AUXILIARY_VERTEX_RADIUS, TIN_DECOR_COLOR, TIN_EDGE_COLOR, TIN_EDGE_WIDTH,
  TIN_FACE_FILL, TIN_QUADRILATERAL_DASH, TIN_QUADRILATERAL_WIDTH, TRANSFORM_TEST_PIN_SVG,
  MAP_OUTLINE_COLOR, MAP_OUTLINE_DASH, MAP_OUTLINE_WIDTH, gcpMarkerSvg, gcpMarkerWidth,
  haloLineLayers, haloPointLayers, svgDataUrl,
} from '../../utils/mapLegend';

const props = defineProps<{
  /** どちらの地図の凡例か（data-testid と開いた中身の id に使う） */
  side: 'illst' | 'merc';
  /** 開いているか（左右の地図で同じ値を持つ） */
  open: boolean;
  /** 三角網の印（システムが置くもの）を出すか。三角網を持たない層では出さない */
  showTin: boolean;
}>();
const emit = defineEmits<{ 'update:open': [boolean] }>();
const { t } = useTranslation();
const toggleRef = ref<HTMLButtonElement | null>(null);
const panelId = `map-legend-panel-${props.side}`;

function measure(text: string): number {
  const context = document.createElement('canvas').getContext('2d');
  if (!context) return 7 * text.length;
  context.font = GCP_LABEL_FONT;
  return context.measureText(text).width;
}
const gcpSwatch = svgDataUrl(gcpMarkerSvg('1', gcpMarkerWidth('1', measure)));
const gcpSelectedSwatch = svgDataUrl(gcpMarkerSvg('1', gcpMarkerWidth('1', measure), GCP_SELECTED_FILL));
const homeSwatch = svgDataUrl(HOME_MARKER_SVG);
const testPinSwatch = svgDataUrl(TRANSFORM_TEST_PIN_SVG);
const correspondingLine = haloLineLayers(CORRESPONDING_LINE_COLOR, CORRESPONDING_LINE_WIDTH);
const tinEdge = haloLineLayers(TIN_EDGE_COLOR, TIN_EDGE_WIDTH, false);
const mapOutline = haloLineLayers(MAP_OUTLINE_COLOR, MAP_OUTLINE_WIDTH, true, MAP_OUTLINE_DASH);
const bendHalo = haloPointLayers(BEND_POINT_RADIUS);

/** RegularShape（points 4・angle 0）の菱形。中心 (10,10) */
function diamond(radius: number): string {
  return `10,${10 - radius} ${10 + radius},10 10,${10 + radius} ${10 - radius},10`;
}
/** RegularShape（points 4・angle π/4）の正方形。radius は中心から角まで */
function square(radius: number): string {
  const half = radius / Math.SQRT2;
  return `${10 - half},${10 - half} ${10 + half},${10 - half} ${10 + half},${10 + half} ${10 - half},${10 + half}`;
}

function onEscape(event: KeyboardEvent) {
  if (!props.open) return;
  event.stopPropagation();
  emit('update:open', false);
  toggleRef.value?.focus();
}
</script>
