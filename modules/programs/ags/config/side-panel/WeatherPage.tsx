import { createComputed, createEffect, createState, For, onCleanup, type Accessor } from "ags"
import { Gtk } from "ags/gtk4"
import Pango from "gi://Pango?version=1.0"
import type { createWeather } from "../services/weather"
import {
  dayOf,
  forecastDays,
  forecastHours,
  forecastToday,
  hourIntervals,
  moonPosition,
  precipitationOutlook,
  pressureTendency,
  sunPosition,
  temperature,
  twilight,
  uvLevel,
  weatherCondition,
  weatherDaylight,
  type WeatherDay,
  type WeatherHour,
} from "../services/weather-state"
import { cssColor, skyOf, type SceneWeather } from "./sky"
import WeatherScene from "./WeatherScene"
import { TrendCard } from "./WeatherTrend"
import { dailyMetrics, hourlyMetrics, type TrendContext } from "./weather-trends"
import { AirQualityCard, DetailTiles, NowcastCard, PollenCard, SkyCard } from "./WeatherCards"
import { measurement, weatherTime, weatherUpdated } from "./weather-format"
import { registerWeatherIcons } from "./weather-icons"
import { point } from "./still"
import { DayPage, HourPage } from "./WeatherDetails"

/** A day or an hour opened from the forecast, by its time. */
type Detail = { kind: "day" | "hour"; time: number }

/** The weather page, with the parts that the panel moves on their own when it opens the page. */
export type WeatherView = ReturnType<typeof createWeatherPage>

export function createWeatherPage({
  weather,
  now,
  active,
  onBack,
}: {
  weather: ReturnType<typeof createWeather>
  now: Accessor<number>
  active: Accessor<boolean>
  onBack: () => void
}) {
  registerWeatherIcons()
  const [choosing, setChoosing] = createState(false)
  const timezone = weather.forecast((value) => value?.timezone ?? "UTC")
  const format = (seconds: number, pattern: string) =>
    weatherTime(seconds, timezone.peek(), pattern)
  const days = createComputed<WeatherDay[]>(() =>
    weather.forecast() ? forecastDays(weather.forecast()!, now()) : [],
  )
  const today = createComputed(() =>
    weather.forecast() ? forecastToday(weather.forecast()!, now()) : undefined,
  )
  const daylight = createComputed(() =>
    weather.forecast() ? weatherDaylight(weather.forecast()!, now()) : true,
  )
  const condition = createComputed(() =>
    weatherCondition(weather.forecast()?.current.code ?? null, daylight()),
  )
  const hours = createComputed<WeatherHour[]>(() =>
    weather.forecast() ? forecastHours(weather.forecast()!, now(), 48) : [],
  )
  const context = createComputed<TrendContext>(() => ({
    timezone: timezone(),
    now: now(),
    air: weather.airQuality(),
  }))
  // Opened details form a trail: the forecast, perhaps a day, perhaps an hour of it.
  const [trail, setTrail] = createState<Detail[]>([])
  const open = (detail: Detail) => setTrail([...trail.peek(), detail])
  const allHours = createComputed<WeatherHour[]>(() =>
    weather.forecast() ? hourIntervals(weather.forecast()!) : [],
  )
  // The open page, while the forecast still has it: a refresh or the date moving on can leave a
  // day or hour behind, and the forecast shows instead.
  const top = createComputed(() => {
    const detail = trail().at(-1)
    if (!detail) return null
    const list: { time: number }[] = detail.kind === "day" ? days() : allHours()
    return list.some((item) => item.time === detail.time) ? detail : null
  })
  const openDay = createComputed(() => {
    const time = trail()
      .filter((detail) => detail.kind === "day")
      .at(-1)?.time
    return days().find((day) => day.time === time)
  })
  const openHour = createComputed(() => {
    const time = trail()
      .filter((detail) => detail.kind === "hour")
      .at(-1)?.time
    return allHours().find((hour) => hour.time === time)
  })
  /** The day or hour before or after the open one, if the forecast has it. */
  const neighbour = (offset: number) =>
    createComputed(() => {
      const detail = top()
      if (!detail) return null
      const list: { time: number }[] = detail.kind === "day" ? days() : allHours()
      return list[list.findIndex((item) => item.time === detail.time) + offset]?.time ?? null
    })
  const previous = neighbour(-1),
    next = neighbour(1)
  const step = (time: number | null) => {
    const detail = top.peek()
    if (detail && time !== null) setTrail([...trail.peek().slice(0, -1), { ...detail, time }])
  }
  function back() {
    if (top.peek()) return setTrail(trail.peek().slice(0, -1))
    setTrail([])
    onBack()
  }
  // Charts return to their first column for another city or a new visit to the page.
  const reset = createComputed(() => `${weather.location()?.id}:${active()}`)
  const outlook = createComputed(() => {
    const value = precipitationOutlook(hours().slice(0, 24))
    if (value.kind === "unknown") return ""
    if (value.kind === "dry") return "No precipitation in the next 24 h"
    const kind = value.snow ? "Snow" : "Rain"
    if (value.kind === "continues") return `${kind} for the next 24 h`
    timezone()
    const at =
      format(value.time, "%F") === format(now() / 1000, "%F")
        ? format(value.time, "%H:%M")
        : format(value.time, "%a %H:%M")
    return value.kind === "starts" ? `${kind} expected from ${at}` : `${kind} easing around ${at}`
  })
  const search = new Gtk.SearchEntry({ placeholder_text: "Search for a city…", hexpand: true })
  search.update_property([Gtk.AccessibleProperty.LABEL], ["Search weather locations"])
  search.connect("search-changed", () => void weather.search(search.text))
  search.connect("map", () => {
    if (choosing.peek() && active.peek()) search.grab_focus()
  })
  let hero!: Gtk.Box
  let heroTemperature!: Gtk.Label
  let sections!: Gtk.Box
  let forecast!: Gtk.Box
  const scroll = (
    <scrolledwindow class="weather-scroll" hscrollbarPolicy={Gtk.PolicyType.NEVER} vexpand>
      <box
        class="weather-content"
        orientation={Gtk.Orientation.VERTICAL}
        spacing={12}
        $={(self: Gtk.Box) => (sections = self)}
      >
        <box
          class="weather-hero"
          orientation={Gtk.Orientation.VERTICAL}
          $={(self: Gtk.Box) => (hero = self)}
        >
          <label
            class="weather-local-time"
            xalign={0}
            visible={weather.forecast((value) => value !== null)}
            label={createComputed(() => {
              timezone()
              return format(now() / 1000, "%A %-d %B · %H:%M")
            })}
          />
          <label
            class="hero-temperature"
            xalign={0}
            label={weather.forecast((value) => temperature(value?.current.temperature))}
            $={(self: Gtk.Label) => (heroTemperature = self)}
          />
          <label class="hero-condition" xalign={0} wrap label={condition((value) => value.text)} />
          <label
            class="weather-hero-detail"
            xalign={0}
            wrap
            visible={weather.forecast((value) => value !== null)}
            label={createComputed(() => {
              const parts = [`Feels like ${temperature(weather.forecast()?.current.feelsLike)}`]
              const day = today()
              if (day) parts.push(`↑ ${temperature(day.high)}  ↓ ${temperature(day.low)}`)
              return parts.join("  ·  ")
            })}
          />
        </box>
        <label
          class="error weather-error"
          xalign={0}
          wrap
          visible={weather.error(Boolean)}
          label={weather.error}
        />
        <label
          class="muted"
          xalign={0}
          visible={createComputed(() => weather.busy() && !weather.forecast())}
          label="Loading weather…"
        />
        <button
          class="primary"
          visible={weather.location((value) => value === null)}
          label="Choose a location"
          onClicked={() => setChoosing(true)}
        />
        <box
          class="weather-forecast"
          visible={weather.forecast(Boolean)}
          orientation={Gtk.Orientation.VERTICAL}
          spacing={12}
          $={(self: Gtk.Box) => (forecast = self)}
        >
          <NowcastCard weather={weather} now={now} />
          <TrendCard
            title="Hourly"
            subtitle={outlook}
            label="Hourly forecast"
            items={hours}
            context={context}
            metrics={hourlyMetrics}
            primary={3}
            layout={{ column: 52, icon: 22, subheading: false, plot: 76 }}
            className="hourly-trend"
            reset={reset}
            onOpen={(time) => open({ kind: "hour", time })}
          />
          <TrendCard
            title="Daily"
            subtitle={days((value) => `${value.length} days`)}
            label="Daily forecast"
            items={days}
            context={context}
            metrics={dailyMetrics}
            primary={3}
            layout={{ column: 64, icon: 26, subheading: true, plot: 84 }}
            className="daily-trend"
            reset={reset}
            onOpen={(time) => open({ kind: "day", time })}
          />
          <DetailTiles
            conditions={weather.forecast((value) => value?.current ?? null)}
            precipitation={today((day) =>
              day
                ? {
                    amount: day.precipitation,
                    chance: day.chance,
                    snowfall: day.snowfall,
                    period: "Today",
                  }
                : null,
            )}
            tendency={createComputed(() =>
              weather.forecast() ? pressureTendency(weather.forecast()!.hours, now()) : null,
            )}
            uvNote={today((day) =>
              day?.uv == null
                ? ""
                : `Up to ${measurement(day.uv, "", 1)} today · ${uvLevel(day.uv).label}`,
            )}
          />
          <AirQualityCard weather={weather} now={now} />
          <PollenCard weather={weather} />
          <SkyCard weather={weather} day={today} now={now} live={createComputed(() => true)} />
        </box>
        <box class="weather-footer" spacing={6}>
          <label
            class="muted updated-at"
            xalign={0}
            hexpand
            label={createComputed(() =>
              weather.busy() ? "Updating…" : weatherUpdated(weather.updatedAt(), now()),
            )}
          />
          <Gtk.LinkButton
            uri="https://open-meteo.com/"
            label="Open-Meteo"
            tooltipText="Weather data by Open-Meteo · CC BY 4.0"
          />
          <Gtk.LinkButton
            visible={weather.airQuality(Boolean)}
            uri="https://atmosphere.copernicus.eu/"
            label="CAMS"
            tooltipText="Air quality: Copernicus Atmosphere Monitoring Service (CAMS) via Open-Meteo"
          />
        </box>
      </box>
    </scrolledwindow>
  ) as Gtk.ScrolledWindow

  const dayPage = DayPage({
    weather,
    day: openDay,
    now,
    context,
    onOpenHour: (time) => open({ kind: "hour", time }),
  })
  const hourPage = HourPage({ weather, hour: openHour, now })
  const pages = new Gtk.Stack({
    hexpand: true,
    vexpand: true,
    hhomogeneous: false,
    vhomogeneous: false,
    transition_type: Gtk.StackTransitionType.SLIDE_LEFT_RIGHT,
    transition_duration: 220,
  })
  const pageScrolls: Record<string, [Gtk.ScrolledWindow, () => Gtk.Widget]> = {
    overview: [scroll, () => hero],
    day: [dayPage.scroll, dayPage.hero],
    hour: [hourPage.scroll, hourPage.hero],
  }
  for (const [name, [page]] of Object.entries(pageScrolls)) pages.add_named(page, name)
  createEffect(() => {
    pages.visible_child_name = top()?.kind ?? "overview"
  })
  const overview = top((detail) => detail === null)
  const heading = createComputed(() => {
    const detail = top(),
      city = weather.location()
    timezone()
    if (detail?.kind === "day" && openDay())
      return { title: format(openDay()!.time, "%A %-d %B"), subtitle: city?.name ?? "" }
    if (detail?.kind === "hour" && openHour())
      return {
        title: format(openHour()!.time, "%A %H:%M"),
        subtitle: [city?.name, format(openHour()!.time, "%-d %B")].filter(Boolean).join(" · "),
      }
    return { title: city?.name ?? "Weather", subtitle: city?.detail ?? "Choose your location" }
  })
  const unit = top((detail) => (detail?.kind === "hour" ? "hour" : "day"))

  const content = (
    <box class="weather-page-content" orientation={Gtk.Orientation.VERTICAL}>
      <box class="weather-header" spacing={8}>
        <button
          class="icon-button weather-back"
          tooltipText={createComputed(() =>
            !top()
              ? "Back to the controls"
              : trail().length === 1
                ? "Back to the forecast"
                : "Back to the day",
          )}
          onClicked={back}
        >
          <image iconName="go-previous-symbolic" pixelSize={20} />
        </button>
        <box orientation={Gtk.Orientation.VERTICAL} hexpand spacing={3}>
          <label
            class="panel-title"
            xalign={0}
            ellipsize={Pango.EllipsizeMode.END}
            label={heading((value) => value.title)}
          />
          <label
            class="muted"
            xalign={0}
            ellipsize={Pango.EllipsizeMode.END}
            label={heading((value) => value.subtitle)}
          />
        </box>
        <button
          class="icon-button"
          visible={top((detail) => detail !== null)}
          sensitive={previous((time) => time !== null)}
          tooltipText={unit((value) => `Previous ${value}`)}
          onClicked={() => step(previous.peek())}
        >
          <image iconName="go-previous-symbolic" pixelSize={17} />
        </button>
        <button
          class="icon-button"
          visible={top((detail) => detail !== null)}
          sensitive={next((time) => time !== null)}
          tooltipText={unit((value) => `Next ${value}`)}
          onClicked={() => step(next.peek())}
        >
          <image iconName="go-next-symbolic" pixelSize={17} />
        </button>
        <button
          class="icon-button"
          visible={overview}
          tooltipText="Change weather location"
          onClicked={() => {
            setChoosing(!choosing.peek())
            if (choosing.peek()) search.grab_focus()
          }}
        >
          <image iconName="find-location-symbolic" pixelSize={17} />
        </button>
        <button
          class="icon-button"
          visible={overview}
          tooltipText="Refresh weather"
          sensitive={createComputed(() => Boolean(weather.location()) && !weather.busy())}
          onClicked={() => void weather.refresh()}
        >
          <image iconName="view-refresh-symbolic" pixelSize={17} />
        </button>
      </box>
      <revealer
        revealChild={createComputed(() => choosing() && overview())}
        transitionType={Gtk.RevealerTransitionType.SLIDE_DOWN}
        transitionDuration={160}
      >
        <box class="weather-location-search" orientation={Gtk.Orientation.VERTICAL} spacing={8}>
          {search}
          <label class="muted" xalign={0} visible={weather.searching} label="Searching…" />
          <label
            class="error"
            xalign={0}
            wrap
            visible={weather.searchError(Boolean)}
            label={weather.searchError}
          />
          <scrolledwindow
            hscrollbarPolicy={Gtk.PolicyType.NEVER}
            propagateNaturalHeight
            maxContentHeight={220}
          >
            <box orientation={Gtk.Orientation.VERTICAL} spacing={6}>
              <For each={weather.results}>
                {(city) => (
                  <button
                    class="location-result"
                    onClicked={() => {
                      weather.select(city)
                      setChoosing(false)
                      search.text = ""
                    }}
                  >
                    <box orientation={Gtk.Orientation.VERTICAL} spacing={3}>
                      <label xalign={0} ellipsize={Pango.EllipsizeMode.END} label={city.name} />
                      <label
                        class="muted"
                        xalign={0}
                        ellipsize={Pango.EllipsizeMode.END}
                        label={city.detail}
                      />
                    </box>
                  </button>
                )}
              </For>
            </box>
          </scrolledwindow>
        </box>
      </revealer>
      {pages}
    </box>
  ) as Gtk.Box
  // The scene shows the weather of whatever is open: now, an hour, or a day around midday.
  const sceneWeather = createComputed<SceneWeather>(() => {
    const forecast = weather.forecast(),
      detail = top()
    const south = (weather.location()?.latitude ?? 0) < 0
    const sky = (day: WeatherDay | undefined, time: number) => {
      const sun = sunPosition(day, time)
      const moon = forecast ? moonPosition(forecast.days, time) : null
      return {
        sun: sun.state === "day" ? sun.progress : sun.state === "polar-day" ? 0.5 : null,
        twilight: twilight(day, time),
        moon: moon?.state === "up" ? moon.progress : null,
        phase: day?.moonPhase ?? null,
        south,
      }
    }
    const hour = openHour(),
      day = openDay()
    if (forecast && detail?.kind === "hour" && hour)
      return {
        code: hour.code,
        day: hour.day,
        wind: hour.wind,
        cloudCover: hour.cloudCover,
        chance: hour.chance,
        intensity: hour.precipitation,
        ...sky(dayOf(forecast, hour.time), hour.time * 1000),
      }
    if (forecast && detail?.kind === "day" && day) {
      const midday =
        day.sunrise && day.sunset && day.sunset > day.sunrise
          ? (day.sunrise + day.sunset) / 2
          : day.time + 12 * 3600
      const near = allHours().reduce<WeatherHour | undefined>(
        (best, hour) =>
          !best || Math.abs(hour.time - midday) < Math.abs(best.time - midday) ? hour : best,
        undefined,
      )
      return {
        code: day.code,
        day: near?.day ?? true,
        wind: near?.wind ?? null,
        cloudCover: near?.cloudCover ?? null,
        chance: day.chance,
        intensity: near?.precipitation ?? null,
        ...sky(day, midday * 1000),
      }
    }
    const time = now()
    const chances = hours()
      .slice(0, 3)
      .flatMap((hour) => (hour.chance === null ? [] : [hour.chance]))
    return {
      code: forecast?.current.code ?? null,
      day: daylight(),
      wind: forecast?.current.wind ?? null,
      cloudCover: forecast?.current.cloudCover ?? null,
      chance: chances.length ? Math.max(...chances) : null,
      intensity: hours()[0]?.precipitation ?? null,
      ...sky(today(), time),
    }
  })
  // The scene fades as the shown page's hero scrolls away, reaching nothing once it has gone.
  const [fade, setFade] = createState(0)
  const updateFade = () => {
    const [page, pageHero] = pageScrolls[pages.visible_child_name ?? "overview"]
    setFade(Math.max(0, Math.min(1, page.vadjustment.value / Math.max(1, pageHero().get_height()))))
  }
  const scrolled = Object.values(pageScrolls).map(
    ([page]) => [page.vadjustment, page.vadjustment.connect("value-changed", updateFade)] as const,
  )
  const switched = pages.connect("notify::visible-child-name", updateFade)
  onCleanup(() => {
    for (const [adjustment, id] of scrolled) adjustment.disconnect(id)
    pages.disconnect(switched)
  })
  /**
   * Where the hero's lines of text are on the sky. They are measured where the page starts, so they
   * don't depend on how far it is scrolled or on whether it is sliding in.
   */
  const textLines = () => {
    const [page, pageHero] = pageScrolls[pages.visible_child_name ?? "overview"]
    const [, view] = pages.compute_bounds(overlay)
    const top = view.get_y() + page.vadjustment.value
    return children(pageHero())
      .filter((child): child is Gtk.Label => child instanceof Gtk.Label && child.get_mapped())
      .flatMap((label) => {
        const [x, y] = label.get_layout_offsets()
        const [, text] = label.get_layout().get_pixel_extents()
        const [placed, start] = label.compute_point(page, point(x, y))
        const from = top + start.y
        return placed && text
          ? [{ top: from, bottom: from + text.height, right: start.x + text.width }]
          : []
      })
  }
  const scene = WeatherScene({ weather: sceneWeather, fade, active, textLines })
  // The page takes the colour of its sky, and keeps that of the panel until there is one.
  const colors = sceneWeather((value) => {
    const sky = skyOf(value)
    return sky && `--page: ${cssColor(sky.page)}; --section: ${cssColor(sky.section)};`
  })
  const overlay = (
    <overlay
      class={colors((value) => (value ? "weather-page sky" : "weather-page"))}
      css={colors((value) => value ?? "")}
      hexpand
      vexpand
    >
      {scene}
    </overlay>
  ) as Gtk.Overlay
  overlay.add_overlay(content)
  overlay.set_measure_overlay(content, true)
  createEffect(() => {
    if (active()) {
      if (!weather.location()) setChoosing(true)
    } else {
      setChoosing(false)
      search.text = ""
      void weather.search("")
      setTrail([])
      scroll.vadjustment.value = 0
    }
  })
  // Another city closes opened details.
  createEffect(() => {
    weather.location()
    setTrail([])
  })
  // A newly opened or stepped-to page starts at its top; going back keeps the page's place.
  let depth = 0
  createEffect(() => {
    const list = trail(),
      detail = list.at(-1)
    if (detail && list.length >= depth) pageScrolls[detail.kind][0].vadjustment.value = 0
    depth = list.length
  })
  const children = (parent: Gtk.Widget) => {
    const list: Gtk.Widget[] = []
    for (let child = parent.get_first_child(); child; child = child.get_next_sibling())
      list.push(child)
    return list
  }
  return {
    widget: overlay,
    scene,
    /** Everything in front of the scene. */
    content,
    scroll,
    temperature: heroTemperature,
    /** Everything above the part that scrolls. */
    header: children(content).filter((child) => child !== pages),
    /** The texts around the large temperature. */
    details: children(hero).filter((child) => child !== heroTemperature),
    /** Everything below the large temperature, from top to bottom. */
    cards: () =>
      children(sections).flatMap((child) =>
        child === hero ? [] : child === forecast ? children(forecast) : [child],
      ),
  }
}
