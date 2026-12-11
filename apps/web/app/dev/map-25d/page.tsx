import { notFound } from 'next/navigation';
import { Map25DPrototype } from '../../../components/map-25d-prototype';

// 2.5D WebGL 原型页仅用于开发：验证自定义投影、深度缓冲与几何拼合。
export default function Map25DPrototypePage() {
  if (process.env.NODE_ENV === 'production') {
    notFound();
  }
  return <Map25DPrototype />;
}
