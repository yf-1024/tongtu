// 模拟参数（docs/modules/sim-engine.md 及其子页）。构造 Simulation 时传入部分字段，其余取默认值。

/** 固定步长（模拟秒）。 */
export const STEP_SECONDS = 0.1;

export interface SimConfig {
  /** 总出行率（每分钟出行次数）。 */
  readonly demandPerMinute: number;
  /**
   * 交通组成：小客车、小货车、大货车、大客车的比例（按总和归一化）。车长、最大加速度、最高车速按车型取（vehicleTypes.ts）。
   * 模拟的默认值只有小客车：路口、变道、匝道等测试的门槛按小客车车流调定；游戏里由 app 传入玩家设置的组成（core/vehicleTypes.ts 的 DEFAULT_VEHICLE_MIX 是它的初始值）。
   */
  readonly vehicleMix: readonly number[];
  /**
   * 掉头出行占小客车出行的比例（0～1）：这类出行从起点先开到某个有掉头连接的路口或掉头开口、掉头，再去终点（routing/viaRoute.ts）。
   * 模拟的默认值为 0（没有掉头出行，各项测试的基线不变）；游戏里由 app 传入（app/TrafficSim.ts 的 DEFAULT_UTURN_SHARE）。
   */
  readonly uturnShare: number;
  /**
   * 步行倍数：步行出行率 = 它 × demandPerMinute（docs/modules/walk-trips.md），只在模拟行人（pedestrians）时有效。
   * 大于 0 时横道上的人是沿路线走过来的，不再按过街流量泊松到达。模拟的默认值为 0（没有步行出行，各项测试的基线不变）；
   * 游戏里由 app 传入（ui/store.ts 的 DEFAULT_WALK_MULTIPLIER），运行中用 Simulation.setWalkMultiplier 改。
   */
  readonly walkMultiplier: number;
  /**
   * 自行车倍数：自行车出行率 = 它 × demandPerMinute（docs/modules/bikes.md"自行车出行"），只在车道图有自行车能骑的车道时有效。
   * 模拟的默认值为 0（没有自行车出行，各项测试的基线不变）；游戏里由 app 传入（ui/store.ts 的 DEFAULT_BIKE_MULTIPLIER），
   * 运行中用 Simulation.setBikeMultiplier 改。
   */
  readonly bikeMultiplier: number;
  /** 掉头出行里，起点到掉头点这一段最多经过的有向路段数；超过的候选不用。 */
  readonly uturnMaxLegSegments: number;
  /** IDM：舒适减速度（m/s²）、最小间距（米）、加速度指数；最大加速度按车型。 */
  readonly idmDecel: number;
  readonly idmMinGap: number;
  readonly idmDelta: number;
  /** IDM 车头时距（秒）的基准值；每辆车在 ±headwaySpread 的比例内随机。 */
  readonly idmHeadway: number;
  readonly headwaySpread: number;
  /** 期望速度系数的范围：v0 = 边限速 × 系数。 */
  readonly speedFactorMin: number;
  readonly speedFactorMax: number;
  /** 找前车的最小查找距离（米）和按车速计算的查找时间（秒）。 */
  readonly leaderRangeMin: number;
  readonly leaderRangeTime: number;
  /** 寻路：每辆车对每条有向路段的代价系数在 1 ± routeFactorSpread 内（routing/astar.ts 的 routeCostFactor）。 */
  readonly routeFactorSpread: number;
  /** 寻路：代价里使用的最低车速（m/s）。 */
  readonly routeMinSpeed: number;
  /** 寻路：转向惩罚（秒）。 */
  readonly turnPenaltyLeft: number;
  readonly turnPenaltyStraight: number;
  readonly turnPenaltyRight: number;
  /** 掉头的惩罚最大：只有终点在身后、或走错车道后，掉头才比绕行便宜。 */
  readonly turnPenaltyUturn: number;
  /**
   * 寻路：短进口道惩罚（秒，每条来不及换完的车道；routing/astar.ts）。驶入变道窗口短于跨 1 条车道的强制变道起点的进口道后，
   * 在上游选最好的车道仍要跨车道才能接上下一个转向时按车道数计入。0 表示不算。
   */
  readonly turnPenaltyShortLane: number;
  /** 定期重新寻路的间隔（秒）；每次在 ±rerouteJitter 的比例内随机。 */
  readonly rerouteInterval: number;
  readonly rerouteJitter: number;
  /**
   * 车速低于 waitSpeed 持续 waitReroute 秒时重新寻路；之后每次所需的静止时间翻倍（waitReroute × 2^n，n 是车动起来之后已触发的次数），
   * 车速回到 waitSpeed 以上时复原。排在队里的车多次算出同一条路，不必反复重算。
   */
  readonly waitSpeed: number;
  readonly waitReroute: number;
  /**
   * 换路阈值：途中重新寻路时，新路线比原路线剩下部分的代价至少省 max(rerouteMinGainRatio × 原代价, rerouteMinGain 秒) 才换，
   * 否则沿原路线走，免得为几秒钟在两条路之间来回换。原路线走不通（作废、换终点、实线区里接不上）时总是换。
   */
  readonly rerouteMinGain: number;
  readonly rerouteMinGainRatio: number;
  /**
   * 寻路启发值用的按终点下界表（routing/goalBounds.ts）沿用多少秒，过期后用到时按当时的通行时间重算。
   * 越短越接近只用当时通行时间的最短路线，算表的开销越大。
   */
  readonly routeBoundRefresh: number;
  /** 每步最多计算的路线数。 */
  readonly routeBudget: number;
  /** 每个出入口排队的出行数上限，超出的出行丢弃并计数。 */
  readonly gatewayQueueLimit: number;
  /** 从门驶出的车汇入最右车道时的车速（m/s，右转出门）；门前后车的让行判定也按这个车速（docs/modules/doors.md）。 */
  readonly doorExitSpeed: number;
  /** 路网里的机动车数上限：到了以后从门出发的出行留在门内排队（docs/design/trips.md"规模"，按满图约 5800 辆高峰车辆取整）。不含自行车。 */
  readonly vehicleLimit: number;
  /** 出行倍数：乘在全部地块出行、货运和过境车流上（交通面板"出行倍数"，docs/design/trips.md"出行量"）；运行中用 Simulation.setTripMultiplier 改。 */
  readonly tripMultiplier: number;
  /** 边统计：车速、流量滑动平均的时间常数（秒）和更新间隔（秒）。 */
  readonly edgeStatsTau: number;
  readonly edgeStatsInterval: number;
  /**
   * 无信号路口的交叉冲突怎样决定先后（junction/arrival.ts）：
   * 'firstCome' 先到先走，预计到达冲突点的时间相差不到 junctionTieTime 时才按让行规则；
   * 'priority' 主干路优先（M2-B4），一直按让行规则。合流冲突两种规则下都依次交替通行。
   */
  readonly junctionRule: 'firstCome' | 'priority';
  /**
   * 按道路等级自动装的信号灯（JunctionGeometry.control 的 auto 为真）是否启用（docs/modules/junction-signals.md）。
   * false 时这些路口按无信号路口处理（没有让行标志，先到先走或主干路优先）；玩家设的信号灯不受影响。浏览器参数 ?signals=off。
   */
  readonly autoSignals: boolean;
  /**
   * 是否模拟行人过街（docs/modules/pedestrians.md）：启用的信号路口里的人行横道按过街流量生成过街的人，穿过横道的车辆让行。
   * false 时不建行人、不查占用，结果与没有行人时逐位相同。浏览器参数 &pedestrians=off。
   */
  readonly pedestrians: boolean;
  /** 行人占用的横向范围：连接边路径在横道上经过的横向区间两侧各加这么宽（米），约为半个车身宽加行人与车的间隔。 */
  readonly pedestrianClearance: number;
  /** 停止线前判定放行时，车辆驶过横道的时间窗口前后各加的余量（秒）。 */
  readonly pedestrianTimeMargin: number;
  /** 寻路：停车让行的进口多算的等待（秒）。信号路口按配时算平均红灯等待（signals/controller.ts 的 routeDelays）。 */
  readonly stopSignRouteDelay: number;
  /** 先到先走：两车预计到达同一冲突点的时间相差不到此值（秒）时按让行规则决定先后。 */
  readonly junctionTieTime: number;
  /** 路口：放行条件里到达冲突点时间前后的余量（秒）。 */
  readonly junctionTimeMargin: number;
  /** 路口：距停止线不到"制动距离 v²/(2b) + 此值"（米）时申请进入。 */
  readonly junctionRequestMargin: number;
  /** 路口：距停止线不到"车速 × 此值"（秒）时登记为将要到达的车，供其他进口判断。 */
  readonly junctionLookahead: number;
  /** 路口：没有获准的车按此减速度（m/s²）也来不及在停止线前停下时视为已承诺；已获准的车按舒适减速度 b 判断。 */
  readonly junctionCommitDecel: number;
  /** 路口：估计最晚离开冲突点的时间时，加速度按 a × 此系数计算。 */
  readonly junctionSlowAccel: number;
  /** 路口里的避让：在冲突点前多远（米）停下；车头进入这段距离即视为占着冲突点。 */
  readonly junctionGuardBuffer: number;
  /** 许可左转：每条机动车左转连接最多几辆车驶入路口、在等待点前等对向空档（holds.ts）。 */
  readonly permissiveHoldMax: number;
  /** 许可左转：路口里在等待点前等着的车，放行条件里的时间余量（秒），代替 junctionTimeMargin。 */
  readonly permissiveHoldMargin: number;
  /** 防死锁兜底：路口里没有车在移动、连续因冲突等待超过此时间（秒）的车先走（排队、等出口腾位的时间不算）。 */
  readonly deadlockWait: number;
  /** 等出口太久的车离开（gridlock.ts）：停在停止线前等出口、junctionWait（不含等灯、等行人）超过此时间（秒）的车移除。 */
  readonly gridlockWait: number;
  /** 路网里自行车总数上限的车道长度（米/辆）：上限 = 非机动车道各列总长 ÷ 此值（biking.ts）。 */
  readonly bikeSpacing: number;
  /** 掉头开口处的掉头车在开口前等待超过此时间（秒）后强行插入：上游的直行车不再驶入开口，让掉头车过去（M5.7-P19a）。 */
  readonly uturnForceWait: number;
  /** 等出口太久的车离开：每隔多少秒检查一次（模拟秒）。 */
  readonly gridlockCheckInterval: number;
  /** 依次交替通行：连接边上有车速低于此值（m/s）的车，视为这个方向在排队或缓慢通过。 */
  readonly junctionSlowSpeed: number;
  /** 依次交替通行（合流冲突）：不按道路等级分主次的合流里，一侧的车等待超过此时间（秒）时两侧交替放行。 */
  readonly junctionTurnWait: number;
  /**
   * 主干路优先时，等待超过 junctionMarginShrinkStart 秒后，时间余量从 junctionTimeMargin 线性减小，
   * 到 junctionMarginShrinkEnd 秒时减到 junctionMarginMin（秒）。先到先走时不减小。
   */
  readonly junctionMarginShrinkStart: number;
  readonly junctionMarginShrinkEnd: number;
  readonly junctionMarginMin: number;
  /**
   * 让行标志决定的冲突里，让行一方的时间余量随等待时间减小（两种 junctionRule 都生效）：等待超过 junctionSignShrinkStart 秒后
   * 从 junctionTimeMargin 线性减小，到 junctionSignShrinkEnd 秒时减到 junctionSignMarginMin（秒）。
   */
  readonly junctionSignShrinkStart: number;
  readonly junctionSignShrinkEnd: number;
  readonly junctionSignMarginMin: number;
  /**
   * 让行标志决定的冲突里，优先一方在冲突点上游有车速低于 junctionSlowSpeed 的车（慢行或排队）、让行一方等待超过此时间（秒）时，
   * 两侧依次交替通过（junction/alternate.ts）。等待从车开始等待、或同一条进口车道上一辆车通过时算起，取较晚的。
   */
  readonly junctionSignTurnWait: number;
  /**
   * 让行一方等待超过此时间（秒，计法同 junctionSignTurnWait）时，优先一方不慢也交替一辆：主路转弯车流比 junctionSlowSpeed
   * 稍快且连续不断时，支路车找不到空档又等不到交替。
   */
  readonly junctionSignMaxWait: number;
  /**
   * 无信号路口里机动车为冲突在停止线前累计等待超过此时间（秒）后，不再避让还没承诺的自行车，只避让已承诺的（M5-124）：
   * 自行车流连续时先到先走下机动车找不到空档；与斑马线车人轮流放行的 VEHICLE_WAIT_LIMIT（30 s）同一量级。
   */
  readonly junctionBikeWait: number;
  /** 同一进口车道上有车等满 junctionBikeWait 后，这条车道的车在此时间内（秒）也要求自行车让行，让排队的车一起通过。 */
  readonly junctionBikeHold: number;
  /** 变道时车身横向余量用的车宽（米，laneChanger.ts，不分车型）。路口冲突范围按各车型自己的车宽，不读它。 */
  readonly junctionBodyWidth: number;
  /** 交叉冲突点占用范围 (wo/2 + (ws/2)|cos θ|) / sin θ（junction/bodyWidth.ts）里 sin θ 的下限。 */
  readonly junctionMinSin: number;
  /** 自由变道（MOBIL）：礼让系数、加速度增益阈值（m/s²）、安全减速度（m/s²）。 */
  readonly mobilPoliteness: number;
  readonly mobilThreshold: number;
  readonly mobilSafeDecel: number;
  /**
   * 靠右行驶：自由变道向左时收益要大于 mobilThreshold + 此值，向右时大于 mobilThreshold − 此值（m/s²）。
   * 车流畅通时车回到右侧车道，被慢车挡住、向左收益足够大时才向左超车。
   */
  readonly keepRightBias: number;
  /**
   * 货车（小货车、大货车）的靠右偏好，取代 keepRightBias（《道路交通安全法实施条例》第四十四条，GB 5768.2-2022 第 6.30 条
   * "货车靠右行驶"）：向左只在被前车明显拖慢时（必要的超车），向右在略有损失时也换。
   */
  readonly truckKeepRightBias: number;
  /**
   * 不从右侧超车：左前车比本车慢、且车速高于此值（m/s）时，本车的加速度不超过以左前车为前车算出的 IDM 加速度；
   * 低于此值视为左侧车道在排队，不限制。
   */
  readonly noRightPassSpeed: number;
  /**
   * 自由变道（MOBIL）每辆车每隔这么久（秒）判定一次，按槽位错开；强制变道每步都判定。
   * 自由变道的判定要在两侧车道各找一次前后车，是每步最贵的部分之一；隔 0.5 s 判定不影响超车的效果。
   */
  readonly freeLaneChangeInterval: number;
  /** 强制变道：越接近实线区，安全减速度从 mobilSafeDecel 逐渐放宽到这个值（m/s²）。 */
  readonly mandatorySafeDecel: number;
  /** 强制变道从实线区之前"此值 + mandatoryPerLane × 需要跨越的车道数"（米）处开始。 */
  readonly mandatoryDistance: number;
  readonly mandatoryPerLane: number;
  /**
   * 普通强制变道的车车速低于 mandatoryStillSpeed 连续找不到间隙超过这个时长（秒）时放弃这条路段上的变道，
   * 沿当前车道开到路口，按走错车道改路线。车道尽头、加速车道、交织段、快速路主线分流前的强制变道不放弃。
   */
  readonly mandatoryGiveUpTime: number;
  /** 判定"近乎静止"的车速上限（m/s），用于 mandatoryGiveUpTime。 */
  readonly mandatoryStillSpeed: number;
  /** 变道后的冷却时间（秒）。 */
  readonly laneChangeCooldown: number;
  /** 自行车按转向换列：离车道末端不到这个距离（米）时，右转的车向右、左转的车向左换列。 */
  readonly bikeTurnColumnRange: number;
  /** 自行车按转向换列的收益加成（m/s²）：加在往转向一侧换列的收益上、从另一侧换列的收益里减去。 */
  readonly bikeTurnColumnBias: number;
  /**
   * 加速车道汇入（docs/modules/ramp-driving.md"加速车道汇入"）：判定换入主线时，主线后车按 IDM 的减速度不得超过此值（m/s²）。
   * 不随紧急程度放宽：汇入车让主线车（实施条例第七十九条），没并进去就在车道尽头停车等。
   */
  readonly rampYieldDecel: number;
  /**
   * 依次交替汇入（实施条例第五十三条）：主线后车车速低于 zipperSpeed（m/s）、汇入车在加速车道上停等超过 zipperWait 秒时，
   * 主线上汇入位置后方最近的一辆车把汇入车当作前车让行。
   */
  readonly zipperSpeed: number;
  readonly zipperWait: number;
  /**
   * 变宽点收掉的车道等车道尽头（不是加速车道）上的强制变道（docs/modules/ramp-driving.md"车道变少"）：除 IDM 外也接受运动学条件，
   * 其中后车的减速度随紧急程度从 rampYieldDecel 放宽到此值（m/s²），换过去后新后车按它减速。
   */
  readonly laneDropYieldDecel: number;
  /**
   * 变宽点收掉的车道等车道尽头上的依次交替：车在尽头停等超过 zipperWait、旁边车道上的后车车速低于此值（m/s）、按 laneDropYieldDecel
   * 停得下时，后车让它（实施条例第五十三条"车道减少的路段…缓慢行驶时，依次交替通行"）。
   */
  readonly laneDropZipperSpeed: number;
  /**
   * 快速路主线上分流前的强制变道（docs/modules/ramp-driving.md"出口排队"）：为了换到另一条主线车道而主动减速（让到目标车道某辆车后方、
   * 按目标车道上的前车减速）时，车速不降到此值（m/s）以下；跟本车道前车照常。高速公路不得在车道内停车（实施条例第八十二条，
   * 第八十五条城市快速路参照执行），期限内没并进去就错过这个出口，按走错车道改路线。
   */
  readonly exitYieldMinSpeed: number;
  /**
   * 交织段（docs/modules/ramp-driving.md"交织"）上分流前要换道的车，为换道主动减速（让到目标车道某辆车后方、按目标车道前车减速）时
   * 车速不低于 max(weaveMinSpeed, √(2 × weaveYieldDecel × 离变道期限的距离))：越接近期限越慢，不在强制变道起点停等；
   * weaveYieldDecel 单位 m/s²，weaveMinSpeed 单位 m/s。
   */
  readonly weaveYieldDecel: number;
  readonly weaveMinSpeed: number;
  /**
   * 快速路、高速公路分流前提早靠向出口一侧（docs/modules/ramp-driving.md"驶出"）：要跨 2 条以上车道才接得上分流后路线的车，
   * 离变道期限（减速车道变道窗口终点）不到此值（米）、还没到强制变道起点时，就按交织段的安全条件往出口一侧换，不为此减速。
   * 2200 m = 出口预告标志起点（减速车道渐变段起点前 2 km，GB 51038-2015 第 9.7.2 条）加约 200 m 的减速车道。
   */
  readonly exitEarlyDistance: number;
  /**
   * 城市道路要转弯的车提前往目标车道换（docs/modules/lane-change.md）：离变道期限不到"turnEarlyDistance + turnEarlyPerLane × 要跨越的车道数"（米）、
   * 还没到强制变道起点时，有舒适的空档就换，一次一条、不减速。依据：交叉路口预告标志设在路口前 120～300 m（GB 5768.2-2022 第 8.3.2.4 条），
   * 交叉口预告标志在告知标志上游 150～500 m（GB 51038-2015 第 8.2.2 条）。
   */
  readonly turnEarlyDistance: number;
  readonly turnEarlyPerLane: number;
  /** 出口排队：减速车道和它上游的最右车道上车速低于此值（m/s）、首尾相接的车算排队，要下匝道的车提前到排队车尾之前变道。 */
  readonly exitQueueSpeed: number;
  /**
   * 变道后的横向偏移（只用于显示）按"行驶 laneChangeOffsetDistance 米"和"经过 laneChangeOffsetTime 秒"中先到的一个线性衰减到 0：
   * 每步取两种衰减量的较大者。只按距离衰减时，从静止起步变道的车一直画在旧车道上，后车跟上来就叠在一起（docs/modules/lane-change.md"横向偏移与朝向"）。
   * 3.5 s 取自常见换道时长 3～5 s 的下限附近：时间越短，拥堵时横向速度越大，车头越转不到位（M5-P57）。
   */
  readonly laneChangeOffsetDistance: number;
  readonly laneChangeOffsetTime: number;
  /** 统计里的平均出行时间只算最近这么长的模拟时间（秒）内完成的出行。 */
  readonly recentTripWindow: number;
  /** 调试：每一步检查不变量并计数（invariants.ts），测试里打开。 */
  readonly debugInvariants: boolean;
}

export const DEFAULT_CONFIG: SimConfig = {
  demandPerMinute: 60,
  vehicleMix: [1, 0, 0, 0],
  uturnShare: 0,
  walkMultiplier: 0,
  bikeMultiplier: 0,
  uturnMaxLegSegments: 10,
  idmDecel: 2.0,
  idmMinGap: 2,
  idmDelta: 4,
  idmHeadway: 1.2,
  headwaySpread: 0.1,
  speedFactorMin: 0.9,
  speedFactorMax: 1.1,
  leaderRangeMin: 150,
  leaderRangeTime: 6,
  routeFactorSpread: 0.15,
  routeMinSpeed: 0.2,
  turnPenaltyLeft: 6,
  turnPenaltyStraight: 3,
  turnPenaltyRight: 2,
  turnPenaltyUturn: 10,
  turnPenaltyShortLane: 10,
  rerouteInterval: 180,
  rerouteJitter: 0.2,
  waitSpeed: 0.5,
  waitReroute: 120,
  rerouteMinGain: 20,
  rerouteMinGainRatio: 0.1,
  routeBoundRefresh: 10,
  routeBudget: 50,
  gatewayQueueLimit: 500,
  doorExitSpeed: 4,
  vehicleLimit: 6000,
  tripMultiplier: 1,
  edgeStatsTau: 30,
  edgeStatsInterval: 1,
  junctionRule: 'firstCome',
  autoSignals: true,
  pedestrians: true,
  pedestrianClearance: 1.5,
  pedestrianTimeMargin: 1,
  stopSignRouteDelay: 3,
  junctionTieTime: 2,
  junctionTimeMargin: 2,
  junctionRequestMargin: 20,
  junctionLookahead: 8,
  junctionCommitDecel: 3,
  junctionSlowAccel: 0.7,
  junctionGuardBuffer: 1.5,
  permissiveHoldMax: 2,
  permissiveHoldMargin: 1,
  deadlockWait: 20,
  gridlockWait: 120,
  bikeSpacing: 40,
  uturnForceWait: 15,
  gridlockCheckInterval: 5,
  junctionSlowSpeed: 15 / 3.6,
  junctionTurnWait: 5,
  junctionMarginShrinkStart: 10,
  junctionMarginShrinkEnd: 40,
  junctionMarginMin: 1,
  junctionSignShrinkStart: 10,
  junctionSignShrinkEnd: 40,
  junctionSignMarginMin: 1,
  junctionSignTurnWait: 30,
  junctionSignMaxWait: 90,
  junctionBikeWait: 30,
  junctionBikeHold: 10,
  junctionBodyWidth: 1.8,
  junctionMinSin: 0.3,
  mobilPoliteness: 0.2,
  mobilThreshold: 0.1,
  mobilSafeDecel: 4,
  keepRightBias: 0.3,
  // 向左要求增益 > 1.7 m/s²，比货车的最大加速度（大货车 0.8、大客车 1.1、小货车 1.6）还大：只在本车道要减速时才超车（M5-P249 前是 1.0，小货车的最大加速度升到 1.6 后不再高于门槛）。
  truckKeepRightBias: 1.6,
  noRightPassSpeed: 30 / 3.6,
  freeLaneChangeInterval: 0.5,
  mandatorySafeDecel: 6,
  mandatoryDistance: 100,
  mandatoryPerLane: 60,
  mandatoryGiveUpTime: 60,
  mandatoryStillSpeed: 0.5,
  laneChangeCooldown: 3,
  bikeTurnColumnRange: 100,
  bikeTurnColumnBias: 1.5,
  rampYieldDecel: 1.5,
  zipperSpeed: 5,
  zipperWait: 3,
  laneDropYieldDecel: 3,
  laneDropZipperSpeed: 30 / 3.6,
  exitYieldMinSpeed: 30 / 3.6,
  weaveYieldDecel: 0.5,
  weaveMinSpeed: 2,
  exitEarlyDistance: 2200,
  turnEarlyDistance: 300,
  turnEarlyPerLane: 100,
  exitQueueSpeed: 15 / 3.6,
  laneChangeOffsetDistance: 30,
  laneChangeOffsetTime: 3.5,
  recentTripWindow: 300,
  debugInvariants: false,
};
