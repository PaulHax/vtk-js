import { vtkObject } from '../../../interfaces';

/**
 * A timed event. Times are in nanoseconds on the GPU clock.
 */
export interface IRenderTimerLogEvent {
  name: string;
  startTime: number;
  endTime: number;

  /**
   * The events that occurred while this event was running.
   */
  events: IRenderTimerLogEvent[];
}

/**
 * The events of a frame.
 */
export interface IRenderTimerLogFrame {
  events: IRenderTimerLogEvent[];
}

export interface IRenderTimerLogInitialValues {
  loggingEnabled?: boolean;
  frameLimit?: number;
}

/**
 * The scoped event that startScopedEvent() begins.
 */
export interface IRenderTimerLogScopedEvent {
  /**
   * End the event. Later calls do nothing.
   */
  stop(): void;
}

export interface vtkRenderTimerLog extends vtkObject {
  /**
   * Get whether the rendering backend can time GPU work.
   */
  isSupported(): boolean;

  /**
   * Mark the start of a new frame, or the end of an old one. Does nothing if
   * no events have been recorded in the current frame.
   */
  markFrame(): void;

  /**
   * Mark the beginning of an event. Events can be nested, and every child
   * event must end before its parent.
   * @param {String} name
   */
  markStartEvent(name: string): void;

  /**
   * Mark the end of the deepest open event.
   */
  markEndEvent(): void;

  /**
   * Begin an event that ends when the returned object's stop() is called.
   * @param {String} name
   */
  startScopedEvent(name: string): IRenderTimerLogScopedEvent;

  /**
   * Get whether a frame with complete timing information is ready. Frames can
   * be read only while logging is enabled.
   */
  frameReady(): boolean;

  /**
   * Remove the first ready frame from the log and return it. The frame has no
   * events when no frame is ready.
   */
  popFirstReadyFrame(): IRenderTimerLogFrame;

  /**
   * Get whether events are recorded.
   * @default false
   */
  getLoggingEnabled(): boolean;

  /**
   * Record events. Disabled by default.
   * @param {Boolean} loggingEnabled
   */
  setLoggingEnabled(loggingEnabled: boolean): boolean;

  /**
   * Get the number of pending and ready frames kept before the oldest are
   * dropped. 0 keeps every frame.
   * @default 32
   */
  getFrameLimit(): number;

  /**
   * Set the number of pending and ready frames kept before the oldest are
   * dropped. 0 keeps every frame.
   * @param {Number} frameLimit
   */
  setFrameLimit(frameLimit: number): boolean;

  /**
   * Release the resources allocated on the graphics device.
   */
  releaseGraphicsResources(): void;
}

/**
 * Get the duration of an event in nanoseconds.
 * @param {IRenderTimerLogEvent} event
 */
export function getElapsedTimeNanoseconds(event: IRenderTimerLogEvent): number;

/**
 * Get the duration of an event in milliseconds.
 * @param {IRenderTimerLogEvent} event
 */
export function getElapsedTimeMilliseconds(event: IRenderTimerLogEvent): number;

/**
 * Get the duration of an event in seconds.
 * @param {IRenderTimerLogEvent} event
 */
export function getElapsedTimeSeconds(event: IRenderTimerLogEvent): number;

/**
 * Method used to decorate a given object (publicAPI+model) with
 * vtkRenderTimerLog characteristics.
 *
 * @param publicAPI object on which methods will be bounds (public)
 * @param model object on which data structure will be bounds (protected)
 * @param {IRenderTimerLogInitialValues} [initialValues] (default: {})
 */
export function extend(
  publicAPI: object,
  model: object,
  initialValues?: IRenderTimerLogInitialValues
): void;

/**
 * Method used to create a new instance of vtkRenderTimerLog.
 * @param {IRenderTimerLogInitialValues} [initialValues] for pre-setting some of its content
 */
export function newInstance(
  initialValues?: IRenderTimerLogInitialValues
): vtkRenderTimerLog;

/**
 * vtkRenderTimerLog measures the GPU execution time of a series of events
 * without stalling the CPU, following VTK's C++ vtkRenderTimerLog.
 *
 * A frame is a collection of events. markFrame() ends the current frame,
 * which waits for the GPU until its results are ready. frameReady() and
 * popFirstReadyFrame() give the ready frames in order.
 *
 * This base class times nothing and isSupported() is false. The render
 * window of a rendering backend gives its implementation through
 * getRenderTimer().
 *
 * ```js
 * const timer = apiSpecificRenderWindow.getRenderTimer();
 * timer.setLoggingEnabled(true);
 * renderWindow.render();
 *
 * // Later, for example before the next render:
 * while (timer.frameReady()) {
 *   console.log(timer.popFirstReadyFrame());
 * }
 * ```
 */
export declare const vtkRenderTimerLog: {
  newInstance: typeof newInstance;
  extend: typeof extend;
  getElapsedTimeNanoseconds: typeof getElapsedTimeNanoseconds;
  getElapsedTimeMilliseconds: typeof getElapsedTimeMilliseconds;
  getElapsedTimeSeconds: typeof getElapsedTimeSeconds;
};
export default vtkRenderTimerLog;
