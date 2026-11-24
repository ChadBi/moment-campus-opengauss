import type { Feature, FeatureCollection, Point } from 'geojson';
import type { GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import { LOCATION_CATEGORIES, locationCategory } from '../constants/locationTypes';
import type { LocationItem } from '../services/locations';

export const MAP_LOCATION_SOURCE_ID = 'campus-location-markers';
export const MAP_LOCATION_LAYER_ID = 'campus-location-marker-symbols';

interface LocationMarkerProperties {
  locationId: number;
  imageId: string;
  name: string;
  locationCategory: string;
  selected: boolean;
}

const imageIdsByMap = new WeakMap<MapLibreMap, Set<string>>();

function createLocationMarkerImage(name: string, path: string, color: string, selected: boolean): ImageData {
  const pixelRatio = 2;
  const height = 36;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d');
  if (!context) throw new Error('2D canvas is unavailable for location markers');

  // Draw Chinese labels locally. The raster style has no remote glyph source.
  const font = '600 12px "PingFang SC", "Microsoft YaHei", "Noto Sans SC", sans-serif';
  const letters = Array.from(name);
  const label = letters.length > 12 ? letters.slice(0, 11).join('') + '…' : name;
  context.font = font;
  const width = Math.ceil(context.measureText(label).width) + 43;
  canvas.width = width * pixelRatio;
  canvas.height = height * pixelRatio;
  context.scale(pixelRatio, pixelRatio);

  context.beginPath();
  context.roundRect(1, 1, width - 2, height - 2, 8);
  context.fillStyle = selected ? '#174d5e' : '#fafcfb';
  context.fill();
  context.strokeStyle = selected ? '#174d5e' : '#c4d0d3';
  context.stroke();

  context.beginPath();
  context.roundRect(5, 5, 26, 26, 5);
  context.fillStyle = selected ? 'rgba(255,255,255,0.18)' : color;
  context.fill();
  context.save();
  context.translate(9, 9);
  context.scale(0.75, 0.75);
  context.lineWidth = 1.8;
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.strokeStyle = '#ffffff';
  context.stroke(new Path2D(path));
  context.restore();

  context.font = font;
  context.fillStyle = selected ? '#ffffff' : '#152629';
  context.textBaseline = 'middle';
  context.fillText(label, 36, height / 2);
  return context.getImageData(0, 0, canvas.width, canvas.height);
}

export function installMapLocationLayer(map: MapLibreMap) {
  if (!map.getSource(MAP_LOCATION_SOURCE_ID)) {
    map.addSource(MAP_LOCATION_SOURCE_ID, {
      type: 'geojson', data: { type: 'FeatureCollection', features: [] },
    });
  }
  if (!map.getLayer(MAP_LOCATION_LAYER_ID)) {
    map.addLayer({
      id: MAP_LOCATION_LAYER_ID, type: 'symbol', source: MAP_LOCATION_SOURCE_ID,
      layout: {
        'icon-image': ['get', 'imageId'],
        'icon-anchor': 'center',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'symbol-sort-key': ['case', ['get', 'selected'], 1, 0],
      },
    });
  }
}

export function setMapLocationLayerData(
  map: MapLibreMap,
  locations: LocationItem[],
  category: string,
  selectedId?: number,
) {
  const source = map.getSource(MAP_LOCATION_SOURCE_ID) as GeoJSONSource | undefined;
  if (!source) return;

  const nextIds = new Set<string>();
  const features: Feature<Point, LocationMarkerProperties>[] = [];
  for (const loc of locations) {
    const type = locationCategory(loc.location_category);
    const selected = loc.id === selectedId;
    const imageId = `campus-place-${loc.id}-${type}-${loc.name}`;
    nextIds.add(imageId);
    if (selected) nextIds.add(imageId + '-selected');
    if (category !== 'all' && type !== category) continue;
    const spriteId = selected ? imageId + '-selected' : imageId;
    const visual = LOCATION_CATEGORIES[type];
    if (!map.hasImage(spriteId)) {
      map.addImage(spriteId, createLocationMarkerImage(loc.name, visual.path, visual.color, selected), { pixelRatio: 2 });
    }
    features.push({
      type: 'Feature',
      id: String(loc.id),
      geometry: { type: 'Point', coordinates: [loc.longitude, loc.latitude] },
      properties: { locationId: loc.id, imageId: spriteId, name: loc.name, locationCategory: type, selected },
    });
  }
  const data: FeatureCollection<Point, LocationMarkerProperties> = { type: 'FeatureCollection', features };
  source.setData(data);
  const obsolete = [...(imageIdsByMap.get(map) ?? [])].filter((id) => !nextIds.has(id) && map.hasImage(id));
  // A source update is asynchronous. Keep sprites for its old tiles until it has settled.
  if (obsolete.length) {
    map.once('idle', () => {
      const current = imageIdsByMap.get(map);
      obsolete.forEach((id) => {
        if (!current?.has(id) && map.hasImage(id)) map.removeImage(id);
      });
    });
  }
  imageIdsByMap.set(map, nextIds);
}

export function clearMapLocationLayer(map: MapLibreMap | null) {
  if (!map) return;
  setMapLocationLayerData(map, [], 'all');
}
