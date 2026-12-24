# How much solar could you generate tomorrow?

Predicted Solar estimates how much electricity your panels could generate tomorrow. It combines a weather forecast with your panels’ location, size and direction.

Tomorrow might look like a good day to run several washes or leave more room in your battery for solar charging.

Predicted Solar shows the forecast in Apple Home. If you’d like GivHome to use it when choosing your overnight charge, see [Solar-Aware Cheap Overnight](OVERNIGHT.md#leave-room-for-sunshine).

## Step 1 — Enable Predicted Solar

Open **Predicted Solar** in GivHome settings and select **Enable Predicted Solar**. Open **Predicted Solar — panels and location**.

## Step 2 — Enter your location

Enter your postcode or location and two-letter country code.

Examples: **GB** — United Kingdom, **IE** — Ireland, **US** — United States, **AU** — Australia, **NZ** — New Zealand.

For the UK, use your full postcode and **GB**. Elsewhere, if your postal code cannot be found, try your town or city.

## Step 3 — Add your solar panels

Select **Add panel group**. PV means *photovoltaic*: solar panels that turn sunlight into electricity.

An **array** is a group of panels with the same direction and slope. East-facing and west-facing panels should be entered separately.

Your installer’s paperwork should contain the details you need.

### Panel group name

Choose a recognisable name, such as **Main roof**, **Garage** or **East roof**.

### Panel capacity (kWp)

**kWp means kilowatt-peak:** the rated power of your panels under standard test conditions.

For ten panels rated at 400 watts each:

**10 × 400 watts = 4,000 watts = 4 kWp**

Enter **4**.

Use the total panel rating for that array, rather than your battery capacity or inverter rating.

### Panel tilt (degrees)

Tilt means how steeply your panels slope.

| Panel position | Enter |
|---|---:|
| Flat, facing upwards | 0° |
| Halfway between flat and upright | 45° |
| Upright | 90° |

Use the angle of the panels themselves.

### Panel direction (degrees)

Azimuth means **the direction your panels face**.

Use your installation paperwork or the compass on your iPhone.

| Direction | Enter |
|---|---:|
| North | 0° |
| East | 90° |
| South | 180° |
| West | 270° |

Directions between these work too: south-west is **225°**.

## Step 4 — Add shading periods, if needed

Add times when an array is regularly shaded by a building, tree or dormer.

Use the 24-hour clock and local time at your installation. For example: **08:00–10:00**.

**GivHome counts that array’s output as zero during the whole shading period.** It does not calculate partial shade, so use this carefully.

Leave blank if unnecessary. Review your shading periods as the seasons change.

## Step 5 — Check Solar 2mrw in Apple Home

Save and follow any Homebridge restart prompt. Open **Solar 2mrw** in Apple Home. The percentage compares tomorrow’s predicted generation with a reference based on the size of your panels.

GivHome uses 4 kWh for every kWp of panels. A 4 kWp system has a 16 kWh reference, so an 8 kWh forecast shows as 50%. The tile runs from 1% to 99%. Look for `[PredictedSolar]` in the Homebridge log to see the forecast and reference in kWh.

The forecast covers generation before household use, charging or export. **kW** measures power and **kWh** measures energy. A 1 kW appliance running for an hour uses 1 kWh.

## Troubleshooting

| Problem | What to check |
|---|---|
| No accessory | Enable Predicted Solar, save and apply your settings. |
| No forecast | Check your internet connection and Homebridge log. |
| Location not found | Check the country code; try a town or city outside the UK. |
| Forecast seems wrong | Check capacity, tilt, direction and shading periods. |
| Forecast dropped after adding shading | Shading periods count that array’s output as zero. |
| Percentage seems wrong | Check the forecast reference. The display is limited to 1–99%. |

[All guides](README.md)
