import Control from 'ol/control/Control'
import { TinyEmitter } from 'tiny-emitter'

import { getLineHeight, addMenuEntries } from './helpers/dom.ts'
import {
    EventTypes,
    ContextMenuEvent,
    CustomEventTypes,
} from './types.ts'
import {
    CSS_CLASSES,
    DEFAULT_ITEMS,
    DEFAULT_OPTIONS,
    MENU_POSITION_BUFFER,
    MENU_POSITION_OFFSET,
    CONTAINER_PADDING_TOTAL,
} from './constants.ts'

import type OlMap from 'ol/Map'
import type { Pixel } from 'ol/pixel'
import type { EventsKey } from 'ol/events'
import type BaseEvent from 'ol/events/Event'
import type { ObjectEvent } from 'ol/Object'
import type { Coordinate } from 'ol/coordinate'
import type { Types as ObjectEventTypes } from 'ol/ObjectEventType'
import type { OnSignature, CombinedOnSignature, EventTypes as OlEventTypes } from 'ol/Observable'

import type {
    Item,
    Options,
    MenuEntry,
    CallbackObject,
} from './types.ts'

import './sass/main.scss'

function assert(condition: unknown, message: string): asserts condition {
    if (!condition) throw new Error(message)
}

export default class ContextMenu extends Control {
    protected map!: OlMap

    protected emitter: TinyEmitter = new TinyEmitter()

    protected container: HTMLDivElement

    protected coordinate: Coordinate = []

    protected pixel: Pixel = []

    protected contextMenuEventListener: (evt: MouseEvent) => void

    protected entryCallbackEventListener: (evt: MouseEvent) => void

    protected mapMoveListener: () => void

    protected escapeListener: (evt: KeyboardEvent) => void

    protected outsidePressListener: (evt: PointerEvent) => void

    protected lineHeight = 0

    protected disabled: boolean

    protected opened: boolean

    protected clampingApplied = false

    protected items: Item[] = []

    protected menuEntries: Map<string, MenuEntry> = new Map()

    declare on: OnSignature<OlEventTypes | `${CustomEventTypes.CLOSE}`, BaseEvent, EventsKey>
        & OnSignature<
            `${CustomEventTypes.OPEN}` | `${CustomEventTypes.BEFOREOPEN}`,
            ContextMenuEvent,
            EventsKey
        >
        & OnSignature<ObjectEventTypes, ObjectEvent, EventsKey>
        & CombinedOnSignature<
            | OlEventTypes
            | ObjectEventTypes
            | `${CustomEventTypes.OPEN}`
            | `${CustomEventTypes.CLOSE}`
            | `${CustomEventTypes.BEFOREOPEN}`,
            EventsKey
        >

    declare once: OnSignature<OlEventTypes | `${CustomEventTypes.CLOSE}`, BaseEvent, EventsKey>
        & OnSignature<
            `${CustomEventTypes.OPEN}` | `${CustomEventTypes.BEFOREOPEN}`,
            ContextMenuEvent,
            EventsKey
        >
        & OnSignature<ObjectEventTypes, ObjectEvent, EventsKey>
        & CombinedOnSignature<
            | OlEventTypes
            | ObjectEventTypes
            | `${CustomEventTypes.OPEN}`
            | `${CustomEventTypes.CLOSE}`
            | `${CustomEventTypes.BEFOREOPEN}`,
            EventsKey
        >

    declare un: OnSignature<OlEventTypes | `${CustomEventTypes.CLOSE}`, BaseEvent, void>
        & OnSignature<
            `${CustomEventTypes.OPEN}` | `${CustomEventTypes.BEFOREOPEN}`,
            ContextMenuEvent,
            EventsKey
        >
        & OnSignature<ObjectEventTypes, ObjectEvent, void>
        & CombinedOnSignature<
            | OlEventTypes
            | ObjectEventTypes
            | `${CustomEventTypes.OPEN}`
            | `${CustomEventTypes.CLOSE}`
            | `${CustomEventTypes.BEFOREOPEN}`,
            void
        >

    options: Options

    constructor(opts: Partial<Options> = {}) {
        assert(typeof opts === 'object', '@param `opts` should be object type!')

        const container = document.createElement('div')

        super({ element: container })

        this.options = { ...DEFAULT_OPTIONS, ...opts }
        const menu = document.createElement('ul')

        container.append(menu)
        // options.width の意味を「固定幅」から「上限幅」へ変える。
        // 固定幅 + box-sizing: border-box では、内容が幅を超えても箱が広がらず文字がはみ出す。
        // max-content と併せることで、短い項目は従来どおり詰まり、長い項目だけが上限で折り返す。
        container.style.width = 'max-content'
        container.style.maxWidth = `${this.options.width}px`
        container.style.pointerEvents = 'none'
        container.classList.add(
            CSS_CLASSES.container,
            CSS_CLASSES.unselectable,
            CSS_CLASSES.hidden,
        )

        this.container = container

        this.contextMenuEventListener = (evt: MouseEvent) => {
            this.handleContextMenu(evt)
        }

        this.entryCallbackEventListener = (evt: MouseEvent) => {
            this.handleEntryCallback(evt)
        }

        this.mapMoveListener = () => {
            this.handleMapMove()
        }

        // 開いている間だけ、Esc で閉じる（ほかの Esc の動きへは渡さない）
        this.escapeListener = (evt: KeyboardEvent) => {
            if (evt.key !== 'Escape' || !this.opened) return
            evt.preventDefault()
            evt.stopPropagation()
            this.closeMenu()
        }

        // 開いている間に地図の外（道具の列・タブ・表など）を押したら閉じる。地図の上の押下は、今までどおり
        // handleContextMenu の受け口が閉じる（その押下を地図の操作にしない）
        this.outsidePressListener = (evt: PointerEvent) => {
            if (!this.opened || this.map.getViewport()?.contains(evt.target as Node | null)) return
            this.closeMenu()
        }
        this.disabled = false
        this.opened = false

        window.addEventListener(
            'beforeunload',
            () => {
                this.removeListeners()
            },
            { once: true },
        )
    }

    clear() {
        for (const id of this.menuEntries.keys()) {
            this.removeMenuEntry(id)
        }

        this.container.replaceChildren()
        this.container.append(document.createElement('ul'))
    }

    enable() {
        this.disabled = false
    }

    disable() {
        this.disabled = true
    }

    getDefaultItems() {
        return DEFAULT_ITEMS
    }

    countItems() {
        return this.menuEntries.size
    }

    extend(items: Item[]) {
        assert(Array.isArray(items), '@param `items` should be an Array.')
        addMenuEntries({
            container: this.container.firstElementChild as HTMLUListElement,
            emitter: this.emitter,
            items,
            menuWidth: this.options.width,
        })
    }

    closeMenu() {
        this.opened = false
        window.removeEventListener('keydown', this.escapeListener, true)
        window.removeEventListener('pointerdown', this.outsidePressListener, true)
        this.container.style.pointerEvents = 'none'
        this.container.classList.add(CSS_CLASSES.hidden)
        this.dispatchEvent(CustomEventTypes.CLOSE)
    }

    isOpen() {
        return this.opened
    }

    updatePosition(pixel: Pixel) {
        assert(Array.isArray(pixel), '@param `pixel` should be an Array.')

        if (this.isOpen()) {
            this.pixel = pixel
            this.positionContainer()
        }
    }

    pop() {
        const last = Array.from(this.menuEntries.keys()).pop()

        last && this.removeMenuEntry(last)
    }

    shift() {
        const first = Array.from(this.menuEntries.keys()).shift()

        first && this.removeMenuEntry(first)
    }

    push(item: Item) {
        item && this.extend([item])
    }

    setMap(map: OlMap): void {
        super.setMap(map)

        if (map) {
            this.map = map

            map.getViewport()?.addEventListener(
                this.options.eventType,
                this.contextMenuEventListener,
                false,
            )

            map.on('movestart', () => {
                this.handleMapMove()
            })

            this.emitter.on(
                CustomEventTypes.ADD_MENU_ENTRY,
                (item: MenuEntry, element: HTMLLIElement) => {
                    this.handleAddMenuEntry(item, element)
                },
                this,
            )

            this.items = this.options.defaultItems
                ? this.options.items.concat(DEFAULT_ITEMS)
                : this.options.items

            addMenuEntries({
                container: this.container.firstElementChild as HTMLUListElement,
                emitter: this.emitter,
                items: this.items,
                menuWidth: this.options.width,
            })

            const entriesLength = this.getMenuEntriesLength()

            this.lineHeight
                = entriesLength > 0
                    ? this.container.offsetHeight / entriesLength
                    : getLineHeight(this.container)
        }
        else {
            window.removeEventListener('keydown', this.escapeListener, true)
            window.removeEventListener('pointerdown', this.outsidePressListener, true)
            this.removeListeners()
            this.clear()
        }
    }

    protected removeListeners() {
        this.map
            .getViewport()
            ?.removeEventListener(this.options.eventType, this.contextMenuEventListener, false)

        this.emitter.off(CustomEventTypes.ADD_MENU_ENTRY)
    }

    protected removeMenuEntry(id: string) {
        let element = document.getElementById(id)

        element?.remove()
        element = null
        this.menuEntries.delete(id)
    }

    protected handleContextMenu(evt: MouseEvent) {
        this.coordinate = this.map.getEventCoordinate(evt)
        this.pixel = this.map.getEventPixel(evt)

        this.dispatchEvent(
            new ContextMenuEvent({
                map: this.map,
                originalEvent: evt,
                type: CustomEventTypes.BEFOREOPEN,
            }),
        )

        if (this.disabled) return

        if (this.options.eventType === EventTypes.CONTEXTMENU) {
            evt.stopPropagation()
            evt.preventDefault()
        }

        setTimeout(() => {
            this.openMenu(evt)
        })

        evt.target?.addEventListener(
            'pointerdown',
            (event) => {
                if (this.opened) {
                    event.stopPropagation()
                    this.closeMenu()
                }
            },
            { once: true },
        )
    }

    protected openMenu(evt: MouseEvent) {
        this.opened = true
        window.addEventListener('keydown', this.escapeListener, true)
        window.addEventListener('pointerdown', this.outsidePressListener, true)
        this.container.style.pointerEvents = 'auto'
        this.positionContainer()
        this.container.classList.remove(CSS_CLASSES.hidden)

        this.dispatchEvent(
            new ContextMenuEvent({
                map: this.map,
                originalEvent: evt,
                type: CustomEventTypes.OPEN,
            }),
        )
    }

    protected getMenuEntriesLength(): number {
        return Array.from(this.menuEntries).filter(
            ([, v]) =>
                v.isSeparator === false && v.isSubmenu === false && v.isInsideSubmenu === false,
        ).length
    }

    protected calculateMenuSize(): { h: number, w: number } {
        const entriesLength = this.getMenuEntriesLength()
        const contentHeight = Math.round(this.lineHeight * entriesLength)
        const calculatedHeight = contentHeight + CONTAINER_PADDING_TOTAL
        const actualHeight = this.container.offsetHeight
        const isVisible = !this.container.classList.contains(CSS_CLASSES.hidden)

        return {
            h: actualHeight > 0 && isVisible ? actualHeight : calculatedHeight,
            w: this.container.offsetWidth,
        }
    }

    protected calculateVerticalPosition(
        mapSize: [number, number],
        spaceLeft: { h: number, w: number },
        menuSize: { h: number, w: number },
    ): number {
        let top: number

        if (spaceLeft.h >= menuSize.h) {
            top = this.pixel[1] - MENU_POSITION_OFFSET

            if (top + menuSize.h > mapSize[1]) {
                top = Math.max(0, mapSize[1] - menuSize.h - MENU_POSITION_BUFFER)
            }
        }
        else {
            top = this.pixel[1] - menuSize.h

            if (top < 0) {
                top = menuSize.h <= mapSize[1] ? 0 : Math.max(0, mapSize[1] - menuSize.h)
            }

            if (top + menuSize.h > mapSize[1]) {
                top = Math.max(0, mapSize[1] - menuSize.h - MENU_POSITION_BUFFER)
            }
        }

        return Math.max(0, Math.min(top, mapSize[1] - menuSize.h - MENU_POSITION_BUFFER))
    }

    protected adjustPositionAfterRender(
        mapSize: [number, number],
        menuSize: { h: number, w: number },
    ) {
        if (!this.container.classList.contains(CSS_CLASSES.hidden)) {
            const renderedHeight = this.container.offsetHeight

            if (renderedHeight > 0 && renderedHeight !== menuSize.h) {
                const currentTop = Number.parseInt(this.container.style.top, 10) || 0

                if (currentTop + renderedHeight > mapSize[1]) {
                    this.container.style.top = `${Math.max(0, mapSize[1] - renderedHeight - MENU_POSITION_BUFFER)}px`
                }
            }
        }
    }

    protected computeVisibleBounds(): {
        vis: { left: number, top: number, right: number, bottom: number }
        minLeft: number
        maxRight: number
        minTop: number
        maxBottom: number
    } | null {
        const mapEl = this.map.getTargetElement() as HTMLElement | null
        if (!mapEl) return null
        const mapRect = mapEl.getBoundingClientRect()
        if (mapRect.width <= 0 || mapRect.height <= 0) return null

        const vw = document.documentElement.clientWidth || window.innerWidth
        const vh = document.documentElement.clientHeight || window.innerHeight
        const vis = {
            left: Math.max(mapRect.left, 0),
            top: Math.max(mapRect.top, 0),
            right: Math.min(mapRect.right, vw),
            bottom: Math.min(mapRect.bottom, vh),
        }
        for (let anc = mapEl.parentElement; anc; anc = anc.parentElement) {
            const st = getComputedStyle(anc)
            const ar = anc.getBoundingClientRect()
            if (st.overflowX !== 'visible') {
                const clipLeft = ar.left + anc.clientLeft
                vis.left = Math.max(vis.left, clipLeft)
                vis.right = Math.min(vis.right, clipLeft + anc.clientWidth)
            }
            if (st.overflowY !== 'visible') {
                const clipTop = ar.top + anc.clientTop
                vis.top = Math.max(vis.top, clipTop)
                vis.bottom = Math.min(vis.bottom, clipTop + anc.clientHeight)
            }
        }
        const parentEl = (this.container.offsetParent as HTMLElement | null) ?? mapEl
        const parentRect = parentEl.getBoundingClientRect()
        const originLeft = parentRect.left + parentEl.clientLeft
        const originTop = parentRect.top + parentEl.clientTop
        return {
            vis,
            minLeft: vis.left - originLeft + MENU_POSITION_BUFFER,
            maxRight: vis.right - originLeft - MENU_POSITION_BUFFER,
            minTop: vis.top - originTop + MENU_POSITION_BUFFER,
            maxBottom: vis.bottom - originTop - MENU_POSITION_BUFFER,
        }
    }

    protected positionContainer() {
        const mapSizeRaw = this.map.getSize() || [0, 0]
        const mapSize: [number, number] = [mapSizeRaw[0] || 0, mapSizeRaw[1] || 0]
        const spaceLeft = {
            h: mapSize[1] - this.pixel[1],
            w: mapSize[0] - this.pixel[0],
        }
        const clampBounds = this.options.clampWithinVisibleBounds?.() ? this.computeVisibleBounds() : null
        if (clampBounds) {
            const availW = Math.max(0, Math.floor(clampBounds.maxRight - clampBounds.minLeft))
            const availH = Math.max(0, Math.floor(clampBounds.maxBottom - clampBounds.minTop))
            this.clampingApplied = true
            this.container.style.minWidth = '0px'
            this.container.style.maxWidth = `${availW > 0 ? Math.min(this.options.width, availW) : this.options.width}px`
            this.container.style.maxHeight = availH > 0 ? `${availH}px` : ''
            this.container.style.overflowY = availH > 0 ? 'auto' : ''
        }
        else if (this.clampingApplied) {
            this.clampingApplied = false
            this.container.style.minWidth = ''
            this.container.style.maxWidth = `${this.options.width}px`
            this.container.style.maxHeight = ''
            this.container.style.overflowY = ''
        }

        const menuSize = this.calculateMenuSize()
        let left: number
        let top: number
        if (clampBounds) {
            const menuW = this.container.offsetWidth || menuSize.w
            const menuH = this.container.offsetHeight || menuSize.h
            const { minLeft, maxRight, minTop, maxBottom, vis } = clampBounds
            const rightCandidate = this.pixel[0] + 5
            const leftCandidate = this.pixel[0] - menuW
            if (rightCandidate >= minLeft && rightCandidate + menuW <= maxRight) {
                left = rightCandidate
            }
            else if (leftCandidate >= minLeft && leftCandidate + menuW <= maxRight) {
                left = leftCandidate
            }
            else {
                left = Math.max(minLeft, Math.min(rightCandidate, maxRight - menuW))
            }
            const rawTop = spaceLeft.h >= menuH ? this.pixel[1] - MENU_POSITION_OFFSET : this.pixel[1] - menuH
            top = Math.max(minTop, Math.min(rawTop, maxBottom - menuH))

            this.container.style.left = `${Math.round(left)}px`
            this.container.style.top = `${Math.round(top)}px`
            this.container.style.right = 'auto'
            this.container.style.bottom = 'auto'

            if (!this.container.classList.contains(CSS_CLASSES.hidden)) {
                const rendered = this.container.getBoundingClientRect()
                let nextLeft = Math.round(left)
                let nextTop = Math.round(top)
                if (rendered.right > vis.right - MENU_POSITION_BUFFER) {
                    nextLeft -= Math.ceil(rendered.right - (vis.right - MENU_POSITION_BUFFER))
                }
                if (rendered.left < vis.left + MENU_POSITION_BUFFER) {
                    nextLeft += Math.ceil(vis.left + MENU_POSITION_BUFFER - rendered.left)
                }
                if (rendered.bottom > vis.bottom - MENU_POSITION_BUFFER) {
                    nextTop -= Math.ceil(rendered.bottom - (vis.bottom - MENU_POSITION_BUFFER))
                }
                if (rendered.top < vis.top + MENU_POSITION_BUFFER) {
                    nextTop += Math.ceil(vis.top + MENU_POSITION_BUFFER - rendered.top)
                }
                nextLeft = Math.max(Math.round(minLeft), nextLeft)
                nextTop = Math.max(Math.round(minTop), nextTop)
                this.container.style.left = `${nextLeft}px`
                this.container.style.top = `${nextTop}px`
            }
        }
        else {
            left = spaceLeft.w >= menuSize.w ? this.pixel[0] + 5 : this.pixel[0] - menuSize.w
            this.container.style.left = `${left}px`

            top = this.calculateVerticalPosition(mapSize, spaceLeft, menuSize)
            this.container.style.top = `${top}px`
            this.container.style.right = 'auto'
            this.container.style.bottom = 'auto'

            this.adjustPositionAfterRender(mapSize, menuSize)
        }
        spaceLeft.w -= menuSize.w

        const containerSubmenuChildren = (container: HTMLUListElement): HTMLLIElement[] =>
            Array.from(container.children).filter(
                (el) => el.tagName === 'LI' && el.classList.contains(CSS_CLASSES.submenu),
            ) as HTMLLIElement[]

        let countSubMenu = 0
        const positionSubmenu = (container: HTMLUListElement, spaceLeftWidth: number) => {
            countSubMenu += 1
            const elements = containerSubmenuChildren(container)

            elements.forEach((element) => {
                const lastLeft
                    = spaceLeftWidth >= menuSize.w ? menuSize.w - 8 : (menuSize.w + 8) * -1

                const submenu = element.querySelector(
                    `ul.${CSS_CLASSES.container}`,
                ) as HTMLUListElement

                const submenuHeight = Math.round(
                    this.lineHeight
                    * Array.from(submenu.children).filter((el) => el.tagName === 'LI').length,
                )

                submenu.style.left = `${lastLeft}px`
                submenu.style.right = 'auto'
                submenu.style.top
                    = spaceLeft.h >= submenuHeight + menuSize.h
                        ? '0'
                        : `-${submenu.offsetHeight - 25}px`
                submenu.style.bottom = 'auto'
                submenu.style.zIndex = String(countSubMenu)

                if (containerSubmenuChildren(submenu).length > 0) {
                    positionSubmenu(submenu, spaceLeftWidth - menuSize.w)
                }
            })
        }

        positionSubmenu(this.container.firstElementChild as HTMLUListElement, spaceLeft.w)
    }

    protected handleMapMove() {
        this.closeMenu()
    }

    protected handleEntryCallback(evt: MouseEvent) {
        evt.preventDefault()
        evt.stopPropagation()

        const target = evt.currentTarget as HTMLLIElement
        const item = this.menuEntries.get(target.id)

        if (!item) return

        const object: CallbackObject = {
            coordinate: this.coordinate,
            data: item.data,
        }

        this.closeMenu()
        item.callback?.(object, this.map)
    }

    protected handleAddMenuEntry(item: MenuEntry, element: HTMLLIElement) {
        this.menuEntries.set(item.id, item)
        this.positionContainer()

        if ('callback' in item && typeof item.callback === 'function') {
            element.addEventListener('click', this.entryCallbackEventListener, false)
        }
    }
}

export {
    type Item,
    type Options,
    type MenuEntry,
    type SingleItem,
    type EventTypes,
    type ItemSeparator,
    type ItemWithNested,
    type CallbackObject,
    type ContextMenuEvent,
    type CustomEventTypes,
} from './types.ts'
