import { BikePlaces } from './engine/biking/bikePlaces';
import { PlaceGrid } from './engine/placeGrid';
import { WalkPlaces } from './engine/walking/walkPlaces';

/** 模拟跑起来以后才按需创建的类：新建的模拟里还没有实例，读检查点（restoreState）时要从这里拿原型。读入报"没有这个类的对象"时加进来。 */
export const LAZY_CLASSES = [WalkPlaces, BikePlaces, PlaceGrid];
