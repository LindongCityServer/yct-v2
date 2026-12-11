import { notFound } from 'next/navigation';
import { Map3DPrototype } from '../../../components/map-3d-prototype';

// 真 3D 透视地图原型：验证透视相机、体块深度、瓦片与标签的观感。
export default function Map3DPrototypePage() {
  if (process.env.NODE_ENV === 'production') {
    notFound();
  }
  return <Map3DPrototype />;
}
