"use strict";

const STATUS_CLASSES = ["info", "error"];
const OVERPASS_ENDPOINTS = [
    "https://overpass.private.coffee/api/interpreter",
    "https://overpass-api.de/api/interpreter",
];

function regionalOverpassEndpoint(latitude, longitude) {
    let region;
    if (longitude < -30) {
        region = latitude < 12 ? "sa" : latitude < 32 && longitude > -120 ? "ca" : "na";
    } else if (longitude < 45 && latitude >= 35) {
        region = "";
    } else if (longitude < 52 && latitude >= -35 && latitude < 35) {
        region = "af";
    } else if (longitude >= 110 && latitude < -10) {
        region = "oc";
    } else if (longitude >= 40 && latitude >= -10) {
        region = "as";
    } else {
        return null;
    }
    return `https://ovp.dresel.systems/api${region ? `-${region}` : ""}/interpreter`;
}

function coordStr(loc) {
    return `${loc.latitude},${loc.longitude}`;
}

function degToRad(deg) {
    return (deg * Math.PI) / 180;
}

function haversineFunc(theta) {
    return (1 - Math.cos(degToRad(theta))) / 2;
}

function haversineDistance(lat1, lon1, lat2, lon2) {
    const haversineGcd =
        haversineFunc(lat2 - lat1) +
        Math.cos(degToRad(lat1)) *
            Math.cos(degToRad(lat2)) *
            haversineFunc(lon2 - lon1);
    const gcd = Math.asin(Math.sqrt(haversineGcd));
    const radiusMeters = 6371e3;
    return 2 * radiusMeters * gcd;
}

function bearingBetween(lat1, lon1, lat2, lon2) {
    const y = Math.sin(degToRad(lon2 - lon1)) * Math.cos(degToRad(lat2));
    const x =
        Math.cos(degToRad(lat1)) * Math.sin(degToRad(lat2)) -
        Math.sin(degToRad(lat1)) *
            Math.cos(degToRad(lat2)) *
            Math.cos(degToRad(lon2 - lon1));
    const theta = Math.atan2(y, x);
    const bearing = ((theta * 180) / Math.PI + 360) % 360;
    return bearing;
}

class Application {
    #pendingFetch = null;
    #onHeading = null;

    constructor() {
        this.statusPane = this.getElemOrFail("status");
        this.compassDiv = this.getElemOrFail("compass");
        this.distanceDiv = this.getElemOrFail("distance");
        this.nameDiv = this.getElemOrFail("name");
        this.pubListElem = this.getElemOrFail("list");

        if (!("geolocation" in navigator)) {
            this.setStatus("Geolocation not available.", "error", true);
        }

        this.currentLocation = null;
        this.currentHeading = null;
        this.nearbyPubs = null;
        this.selectedPubId = null;

        this.#onHeading = this.setHeading.bind(this);

        this.setStatus("Fetching location", "info");
        addEventListener("deviceorientationabsolute", this.#onHeading);
        this.watchId = navigator.geolocation.watchPosition(
            this.setCoords.bind(this),
        );
    }

    getElemOrFail(elemId) {
        const elem = document.getElementById(elemId);
        if (elem === null) {
            this.setStatus(
                `Fatal: Could not locate #${elemId}.`,
                "error",
                true,
            );
        }
        return elem;
    }

    setHeading(orientationEvent) {
        this.currentHeading = 360 - orientationEvent.alpha;
        this.updateBearingUI();
        // console.debug("Current heading", this.currentHeading);
    }

    setCoords(position) {
        const oldCoords = this.currentLocation;
        this.currentLocation = position.coords;
        console.debug("Current coords", this.currentLocation);
        this.updateUI();

        if (oldCoords !== null) {
            const distanceChange = haversineDistance(
                this.currentLocation.latitude,
                this.currentLocation.longitude,
                oldCoords.latitude,
                oldCoords.longitude,
            );
            if (distanceChange < 250) {
                return;
            }
        }
        if (!this.#pendingFetch) {
            this.#pendingFetch = this.fetchNearbyPubs().finally(() => {
                this.#pendingFetch = null;
            });
        }
    }

    async fetchNearbyPubs() {
        this.setStatus("Fetching nearby pubs", "info");

        const overPassQuery =
            `[out:json][timeout:25];\n` +
            `nwr["amenity"="pub"]` +
            `(around:1000,${this.currentLocation.latitude},${this.currentLocation.longitude});\n` +
            `out center;\n`;
        const params = new URLSearchParams();
        params.append("data", overPassQuery);

        let json = null;
        const regionalEndpoint = regionalOverpassEndpoint(
            this.currentLocation.latitude,
            this.currentLocation.longitude,
        );
        for (const endpoint of [regionalEndpoint, ...OVERPASS_ENDPOINTS].filter(Boolean)) {
            try {
                const response = await fetch(`${endpoint}?${params}`);
                if (!response.ok) {
                    throw new Error(`HTTP ${response.status}`);
                }
                json = await response.json();
                break;
            } catch (error) {
                console.warn(`Overpass request failed at ${endpoint}:`, error);
            }
        }
        if (json === null) {
            this.setStatus("Could not fetch nearby pubs. Reload to retry.", "error");
            return;
        }
        const results = (json?.elements ?? []).map((r) => {
            if ("center" in r) {
                return {
                    latitude: r["center"]["lat"],
                    longitude: r["center"]["lon"],
                    name: r["tags"]["name"],
                    id: r["id"],
                };
            } else {
                return {
                    latitude: r["lat"],
                    longitude: r["lon"],
                    name: r["tags"]["name"],
                    id: r["id"],
                };
            }
        });
        this.nearbyPubs = results;
        this.updateUI();

        console.debug("Fetched pubs: ", this.nearbyPubs);
    }

    selectedPub() {
        if (this.selectedPubId) {
            const pub = this.nearbyPubs.find(
                (p) => p.id === this.selectedPubId,
            );
            if (pub !== undefined) {
                return pub;
            }
        }

        const pubs = this.nearbyPubs.toSorted(this.#distanceSort.bind(this));
        const closestPub = pubs[0];
        return closestPub;
    }

    #distanceSort(pub1, pub2) {
        const d1 = haversineDistance(
            this.currentLocation.latitude,
            this.currentLocation.longitude,
            pub1.latitude,
            pub1.longitude,
        );
        const d2 = haversineDistance(
            this.currentLocation.latitude,
            this.currentLocation.longitude,
            pub2.latitude,
            pub2.longitude,
        );
        return d1 - d2;
    }

    updateBearingUI() {
        if (
            this.currentHeading === null ||
            this.currentLocation === null ||
            this.nearbyPubs === null ||
            this.nearbyPubs.length === 0
        ) {
            return;
        }
        const ourLat = this.currentLocation.latitude;
        const ourLon = this.currentLocation.longitude;

        const closestPub = this.selectedPub();

        const bearing = bearingBetween(
            ourLat,
            ourLon,
            closestPub.latitude,
            closestPub.longitude,
        );

        const relBearing = (bearing - this.currentHeading + 360) % 360;
        const shortRelBearing = ((relBearing + 540) % 360) - 180;

        this.compassDiv.style.transform = `rotate(${shortRelBearing}deg)`;
    }

    updateUI() {
        if (this.currentLocation === null) {
            this.setStatus("Could not find current location.", "error");
            return;
        }
        if (this.nearbyPubs === null || this.nearbyPubs.length === 0) {
            const { latitude, longitude, accuracy } = this.currentLocation;
            const accuracyText = Number.isFinite(accuracy)
                ? ` (accuracy about ${Math.round(accuracy)} m)`
                : "";
            this.setStatus(
                `No pubs found within 1 km of ${latitude.toFixed(4)}, ${longitude.toFixed(4)}${accuracyText}.`,
                "info",
            );
            this.nameDiv.style.display = "none";
            this.compassDiv.style.display = "none";
            this.pubListElem.style.display = "none";
            this.distanceDiv.style.display = "none";
            return;
        }
        this.clearStatus();
        this.compassDiv.style.display = "block";
        this.distanceDiv.style.display = "block";

        const ourLat = this.currentLocation.latitude;
        const ourLon = this.currentLocation.longitude;

        const closestPub = this.selectedPub();

        const distance = haversineDistance(
            ourLat,
            ourLon,
            closestPub.latitude,
            closestPub.longitude,
        );

        this.setDistance(distance);
        this.setName(closestPub);
        this.setNearbyPubsDisplay();

        this.updateBearingUI();
    }

    setNearbyPubsDisplay() {
        const lat = this.currentLocation.latitude;
        const lon = this.currentLocation.longitude;

        const elem = this.pubListElem;
        const createLinkElem = (pub) => {
            const distance = haversineDistance(
                lat,
                lon,
                pub.latitude,
                pub.longitude,
            );
            const distanceStr = this.distanceStr(distance);

            const li = document.createElement("li");
            const input = document.createElement("input");
            input.setAttribute("name", "selected-pub");
            input.setAttribute("type", "radio");
            input.checked = this.selectedPubId === pub.id;

            input.addEventListener("change", () => {
                this.selectedPubId = pub.id;
                this.updateUI();
            });

            const a = document.createElement("a");
            a.setAttribute("href", this.mapsHref(pub));
            a.appendChild(document.createTextNode(pub.name ?? "Unnamed Pub"));

            li.appendChild(input);
            li.appendChild(a);
            li.appendChild(document.createTextNode(` (${distanceStr})`));

            return li;
        };
        const oldUl = elem.getElementsByTagName("ul")[0];
        const newUl = document.createElement("ul");

        const pubs = this.nearbyPubs.toSorted(this.#distanceSort.bind(this));
        const linkElems = pubs.map(createLinkElem);
        for (const elem of linkElems) {
            newUl.appendChild(elem);
        }
        oldUl.replaceWith(newUl);

        elem.style.display = "block";
    }

    distanceStr(meters) {
        let distanceStr = meters.toFixed(0);
        let units = "m";

        if (meters > 1000) {
            distanceStr = (meters / 1000).toFixed(2);
            units = "km";
        }
        return `${distanceStr}${units}`;
    }

    setDistance(meters) {
        this.distanceDiv.innerHTML = this.distanceStr(meters);
        this.distanceDiv.style.display = "block";
    }

    mapsHref(pub) {
        const mapUrl = new URL("https://www.google.com/maps/dir/");
        mapUrl.searchParams.append("api", 1);
        mapUrl.searchParams.append("origin", coordStr(this.currentLocation));
        mapUrl.searchParams.append("destination", coordStr(pub));
        mapUrl.searchParams.append("travelmode", "walking");
        return `${mapUrl}`;
    }

    setName(closestPub) {
        const a = document.createElement("a");
        a.href = this.mapsHref(closestPub);
        a.appendChild(
            document.createTextNode(closestPub.name ?? "Unnamed Pub"),
        );
        this.nameDiv.replaceChildren(a);
        this.nameDiv.style.display = "block";
    }

    setStatus(msg, level, fatal = false) {
        if (this.statusPane !== null) {
            for (const statusClass of STATUS_CLASSES) {
                this.statusPane.classList.remove(statusClass);
            }
            this.statusPane.classList.add(level);
            this.statusPane.innerHTML = msg;
            this.statusPane.style.display = "block";
        }
        if (fatal) {
            throw new Error(msg);
        }
    }

    clearStatus() {
        this.statusPane.innerHTML = "";
        this.statusPane.style.display = "none";
    }

    dispose() {
        removeEventListener("deviceorientationabsolute", this.#onHeading);
        navigator.geolocation.clearWatch(this.watchId);
    }
}

const application = new Application();
