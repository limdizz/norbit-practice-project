// ===== КОНСТАНТЫ ТАЙМЗОНЫ (МСК / UTC+3) =====
const MOSCOW_TZ = 'Europe/Moscow';
const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000;

/**
 * Возвращает текущие компоненты московской даты/времени.
 */
function getNowMoscowParts() {
    const msk = new Date(Date.now() + MOSCOW_OFFSET_MS);
    return {
        year: msk.getUTCFullYear(),
        month: msk.getUTCMonth() + 1,
        day: msk.getUTCDate(),
        hours: msk.getUTCHours(),
        minutes: msk.getUTCMinutes()
    };
}

/**
 * Строка "DD.MM.YYYY" (московская дата) → UTC-миллисекунды на 00:00 МСК.
 */
function moscowDateStrToUtcMs(dateStr) {
    const [day, month, year] = dateStr.split('.').map(Number);
    return Date.UTC(year, month - 1, day, 0, 0, 0, 0) - MOSCOW_OFFSET_MS;
}

/**
 * Строка "DD.MM.YYYY" (московская дата) → ISO-строка UTC с суффиксом "Z" на 00:00 МСК.
 */
function moscowDateStrToUtcIso(dateStr) {
    return new Date(moscowDateStrToUtcMs(dateStr)).toISOString();
}

/**
 * Форматирует UTC-миллисекунды в московскую календарную дату "DD.MM.YYYY".
 */
function formatUtcMsAsMoscowDate(utcMs) {
    const msk = new Date(utcMs + MOSCOW_OFFSET_MS);
    const day = String(msk.getUTCDate()).padStart(2, '0');
    const month = String(msk.getUTCMonth() + 1).padStart(2, '0');
    const year = msk.getUTCFullYear();
    return `${day}.${month}.${year}`;
}

document.addEventListener('DOMContentLoaded', function () {
    console.log('Страница инструмента загружается...');
    initializePage();

    window.addEventListener('popstate', function () {
        console.log('Обнаружено изменение истории браузера');
        initializePage();
    });
});

let currentInstrument = null;
let instrumentBookings = [];
let instrumentBookingsLoaded = false;
let maxDaysForBooking = 14;

function setBookButtonState(enabled, reasonText) {
    const btn = document.getElementById('book_button');
    if (!btn) return;

    if (!enabled) {
        btn.disabled = true;
        btn.style.opacity = '0.5';
        btn.style.cursor = 'not-allowed';
        const statusEl = document.getElementById('inst-status');
        if (statusEl) {
            statusEl.textContent = reasonText || 'На выбранные даты инструмент занят';
            statusEl.style.color = '#e44d26';
        }
    } else {
        btn.disabled = false;
        btn.style.opacity = '1';
        btn.style.cursor = 'pointer';
        const statusEl = document.getElementById('inst-status');
        if (statusEl) {
            statusEl.textContent = '';
        }
    }
}

function isInstrumentSelectionConflicting() {
    if (!instrumentBookingsLoaded) return false;
    if (!Array.isArray(instrumentBookings) || instrumentBookings.length === 0) return false;

    const startDateStr = document.getElementById('start_date')?.value;
    const endDateStr = document.getElementById('end_date')?.value;

    if (!startDateStr || !endDateStr) return true;

    const candidateStartMs = moscowDateStrToUtcMs(startDateStr);
    const candidateEndMs = moscowDateStrToUtcMs(endDateStr);
    if (Number.isNaN(candidateStartMs) || Number.isNaN(candidateEndMs)) return true;

    if (candidateStartMs >= candidateEndMs) return true;

    return instrumentBookings.some(b => {
        const bStartMs = new Date(b.startTime ?? b.StartTime).getTime();
        const bEndMs = new Date(b.endTime ?? b.EndTime).getTime();
        if (Number.isNaN(bStartMs) || Number.isNaN(bEndMs)) return false;
        return candidateStartMs < bEndMs && candidateEndMs > bStartMs;
    });
}

function updateBookButtonBySelection() {
    const startDateStr = document.getElementById('start_date')?.value;
    const endDateStr = document.getElementById('end_date')?.value;

    if (!startDateStr || !endDateStr) {
        setBookButtonState(false, 'Выберите доступные даты');
        return;
    }

    const isConflicting = isInstrumentSelectionConflicting();
    if (isConflicting) {
        setBookButtonState(false, 'Инструмент занят на выбранные даты');
    } else {
        setBookButtonState(true);
    }
}

const categoryTranslations = {
    "Electric Guitars": "Электрогитары",
    "Classical Guitars": "Классические гитары",
    "Microphones": "Микрофоны",
    "Synths": "Клавишные",
    "Bass Guitars": "Бас-гитары",
    "Drums": "Ударные установки"
};

const colorTranslations = {
    "natural": "Натуральный",
    "sunburst": "Санбёрст",
    "black": "Чёрный",
    "white": "Белый",
    "red": "Красный",
    "blue": "Синий",
    "green": "Зелёный",
    "yellow": "Жёлтый",
    "brown": "Коричневый",
    "gray": "Серый",
    "purple": "Фиолетовый",
    "pink": "Розовый",
    "orange": "Оранжевый",
    "silver": "Серебряный",
    "gold": "Золотой"
};

function initializePage() {
    loadInstrumentData();
    initDateSelects();
    initNavigation();
}

async function loadInstrumentData() {
    const instrumentId = getInstrumentIdFromURL();
    console.log('Загружаем инструмент с ID:', instrumentId);

    if (!instrumentId) {
        showInstrumentNotFound();
        return;
    }

    try {
        const userData = JSON.parse(localStorage.getItem('userData') || '{}');
        const userId = userData.userUid || userData.uid || userData.id;
        if (userId) {
            try {
                const subResp = await fetch(`https://localhost:7123/api/UserSubscriptionsAdvanced/active/${userId}`);
                if (subResp.ok) {
                    const activeSub = await subResp.json();
                    const discount = activeSub.plan?.discountPercentage || activeSub.discountPercentage || activeSub.Plan?.DiscountPercentage || 0;
                    localStorage.setItem('userDiscount', discount);
                } else if (subResp.status === 404) {
                    localStorage.setItem('userDiscount', '0');
                }
            } catch (e) { console.warn("Скидка не загружена", e); }
        }

        const response = await fetch(`https://localhost:7123/api/Equipments/${instrumentId}`);

        if (!response.ok) {
            throw new Error('Инструмент не найден');
        }

        const apiData = await response.json();
        currentInstrument = mapApiDataToUi(apiData);

        renderInstrumentDetails(currentInstrument);
        updatePageTitle(currentInstrument.name);

        updateBookingButton();
        initPriceCalculation();

        try {
            const bookingsResp = await fetch(`https://localhost:7123/api/BookingsAdvanced/byInstrument/${currentInstrument.id}`);
            if (bookingsResp.ok) {
                instrumentBookings = await bookingsResp.json();
                instrumentBookingsLoaded = true;
            }
        } catch (e) {
            console.warn('Не удалось загрузить бронирования инструмента для отключения дат:', e);
        }

        const startSelect = document.getElementById('start_date');
        if (startSelect && startSelect.value) {
            updateEndDateOptions(startSelect.value);
            updatePriceCalculation();
            updateBookButtonBySelection();
        }

        addToBrowserHistory(instrumentId);

    } catch (error) {
        console.error('Ошибка загрузки:', error);
        showInstrumentNotFound();
    }
}

function mapApiDataToUi(item) {
    const translatedCategory = categoryTranslations[item.category] || item.category;
    const translatedColor = colorTranslations[item.color?.toLowerCase()] || item.color || "Не указан";
    const translatedHandedness = item.handedness === "lefty" ? "Левша" :
        item.handedness === "righty" ? "Правша" : "Универсальный";

    let translatedCondition = "Хорошее";
    if (item.currentCondition === "excellent") translatedCondition = "Отличное состояние";
    if (item.currentCondition === "good") translatedCondition = "Хорошее состояние";
    if (item.currentCondition === "unsignificant defects") translatedCondition = "Незначительные дефекты";
    if (item.currentCondition === "repairing") translatedCondition = "В ремонте";

    const featuresList = [
        item.color ? `Цвет: ${translatedColor}` : "Цвет не указан",
        item.handedness ? `Ориентация: ${item.handedness}` : "Универсальный",
        item.isRentable ? "Доступен для аренды" : "Временно недоступен"
    ];

    return {
        id: item.equipmentId,
        name: item.name,
        price: item.rentalPrice || 0,
        image: item.imageUrl || "img/file_not_found.png",
        category: translatedCategory,
        description: item.description || "Описание отсутствует",
        features: featuresList,
        condition: translatedCondition,
        color: translatedColor || "Не указан",
        handedness: translatedHandedness || "Правша",
        isRentable: item.isRentable
    };
}

function getInstrumentIdFromURL() {
    const urlParams = new URLSearchParams(window.location.search);
    const id = urlParams.get('id');
    return id ? parseInt(id) : null;
}

function addToBrowserHistory(instrumentId) {
    const newUrl = `instrument.html?id=${instrumentId}`;
    if (!window.location.href.includes(`id=${instrumentId}`)) {
        window.history.pushState({ instrumentId }, '', newUrl);
    }
}

function renderInstrumentDetails(instrument) {
    const img = document.getElementById('inst-image');
    if (img) {
        img.src = instrument.image;
        img.alt = instrument.name;
    }

    setText('inst-category', instrument.category);
    setText('inst-name', instrument.name);

    const priceDisplay = document.getElementById('inst-price-display');
    if (priceDisplay) {
        const discountPercent = parseInt(localStorage.getItem('userDiscount') || '0');

        if (discountPercent > 0) {
            const discountedPrice = Math.round(instrument.price * (1 - discountPercent / 100));
            priceDisplay.innerHTML = `
            <span class="original-price">${instrument.price} ₽</span>
            <b class="discounted-price">${discountedPrice} ₽ / сутки</b>
        `;
        } else {
            priceDisplay.textContent = `${instrument.price} ₽ / сутки`;
        }
    }

    const extraInfo = document.getElementById('inst-details-extra');
    if (extraInfo) {
        extraInfo.innerHTML = `
            <p><strong>Состояние:</strong> ${instrument.condition}</p>
            <p><strong>Цвет:</strong> ${instrument.color}</p>
            <p><strong>Ориентация:</strong> ${instrument.handedness}</p>
        `;
    }

    const statusEl = document.getElementById('inst-status');
    const btn = document.getElementById('book_button');

    if (statusEl) {
        if (instrument.isRentable === false) {
            statusEl.innerHTML = '<span class="status-unavailable">Временно недоступен</span>';
            if (btn) {
                btn.disabled = true;
                btn.style.opacity = '0.5';
                btn.style.cursor = 'not-allowed';
            }
        } else {
            statusEl.innerHTML = '<span class="status-available">В наличии</span>';
            if (btn) {
                btn.disabled = false;
                btn.style.opacity = '1';
                btn.style.cursor = 'pointer';
            }
        }
    }
}

function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
}

function clearDynamicElements() {
    const elementsToRemove = ['.instrument-details', '.price-calculator'];
    elementsToRemove.forEach(selector => {
        const element = document.querySelector(selector);
        if (element) element.remove();
    });
}

function initDateSelects() {
    const startDateSelect = document.getElementById('start_date');
    const endDateSelect = document.getElementById('end_date');

    if (startDateSelect && endDateSelect) {
        populateDateSelects(startDateSelect, endDateSelect);

        startDateSelect.addEventListener('change', function () {
            updateEndDateOptions(this.value);
            updatePriceCalculation();
            updateBookButtonBySelection();
        });

        endDateSelect.addEventListener('change', function () {
            updatePriceCalculation();
            updateBookButtonBySelection();
        });
    }
}

function populateDateSelects(startSelect, endSelect) {
    // Строим список дат относительно текущей даты в МСК
    const nowMsk = getNowMoscowParts();
    const todayMskUtcMs = moscowDateStrToUtcMs(
        `${String(nowMsk.day).padStart(2, '0')}.${String(nowMsk.month).padStart(2, '0')}.${nowMsk.year}`
    );

    startSelect.innerHTML = '';
    endSelect.innerHTML = '';

    for (let i = 0; i < maxDaysForBooking; i++) {
        const dateString = formatUtcMsAsMoscowDate(todayMskUtcMs + i * 86400000);
        const startOption = document.createElement('option');
        startOption.value = dateString;
        startOption.textContent = dateString;
        startSelect.appendChild(startOption);
    }

    const todayStr = formatUtcMsAsMoscowDate(todayMskUtcMs);
    const tomorrowStr = formatUtcMsAsMoscowDate(todayMskUtcMs + 86400000);

    updateEndDateOptions(todayStr);

    startSelect.value = todayStr;
    if (Array.from(endSelect.options).some(o => o.value === tomorrowStr && !o.disabled)) {
        endSelect.value = tomorrowStr;
    }
}

function updateEndDateOptions(selectedStartDate) {
    const endDateSelect = document.getElementById('end_date');
    if (!endDateSelect) return;

    const startUtcMs = moscowDateStrToUtcMs(selectedStartDate);
    endDateSelect.innerHTML = '';

    let firstEnabledValue = null;

    for (let i = 1; i <= maxDaysForBooking; i++) {
        const candidateEndUtcMs = startUtcMs + i * 86400000;
        const dateString = formatUtcMsAsMoscowDate(candidateEndUtcMs);

        const option = document.createElement('option');
        option.value = dateString;

        let disabledByConflict = false;
        if (instrumentBookingsLoaded && Array.isArray(instrumentBookings) && instrumentBookings.length > 0) {
            disabledByConflict = instrumentBookings.some(b => {
                const bStartMs = new Date(b.startTime ?? b.StartTime).getTime();
                const bEndMs = new Date(b.endTime ?? b.EndTime).getTime();
                if (Number.isNaN(bStartMs) || Number.isNaN(bEndMs)) return false;

                // Пересечение полуинтервалов [startUtcMs, candidateEndUtcMs) в UTC
                return startUtcMs < bEndMs && candidateEndUtcMs > bStartMs;
            });
        }

        if (disabledByConflict) {
            option.disabled = true;
            option.textContent = `${dateString} (занято)`;
        } else {
            option.textContent = dateString;
            if (firstEnabledValue === null) firstEnabledValue = dateString;
        }

        endDateSelect.appendChild(option);
    }

    if (firstEnabledValue !== null) {
        endDateSelect.value = firstEnabledValue;
        updateBookButtonBySelection();
        return;
    }

    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Нет свободных дат';
    placeholder.disabled = true;
    placeholder.selected = true;
    endDateSelect.appendChild(placeholder);
    updateBookButtonBySelection();
}

function initPriceCalculation() {
    updatePriceCalculation();
}

function updatePriceCalculation() {
    if (!currentInstrument) return;

    const discountPercent = parseInt(localStorage.getItem('userDiscount') || '0');
    const startDate = document.getElementById('start_date')?.value;
    const endDate = document.getElementById('end_date')?.value;

    if (!startDate || !endDate) return;

    const days = calculateDaysDifference(startDate, endDate);

    const daysCountElement = document.getElementById('days-count');
    const totalPriceElement = document.getElementById('total-price');

    const totalPrice = discountPercent > 0
        ? Math.round(days * currentInstrument.price * (100 - discountPercent) / 100)
        : days * currentInstrument.price;

    if (daysCountElement && totalPriceElement) {
        daysCountElement.textContent = days;
        if (discountPercent > 0) {
            const originalTotal = days * currentInstrument.price;
            totalPriceElement.innerHTML = `
                <span class="original-price">${originalTotal} ₽</span>
                <b class="final-price" style="margin-left: 5px;">${totalPrice} ₽</b>
                <div class="discount-info">Скидка ${discountPercent}%</div>
            `;
        } else {
            totalPriceElement.textContent = `₽${totalPrice}`;
        }
    }
}

function updateBookingButton() {
    const bookButton = document.getElementById('book_button') || document.querySelector('.card_item');

    if (bookButton) {
        const newBookButton = bookButton.cloneNode(true);
        bookButton.parentNode.replaceChild(newBookButton, bookButton);

        newBookButton.addEventListener('click', function (e) {
            e.preventDefault();
            handleBooking();
        });

        if (!newBookButton.id) newBookButton.id = 'book_button';
    }
}

async function handleBooking() {
    if (!currentInstrument) {
        alert("Ошибка: Инструмент не загружен");
        return;
    }

    const userData = JSON.parse(localStorage.getItem('userData') || '{}');
    const userUid = userData.userUid || userData.uid;

    if (!userUid) {
        alert("Пожалуйста, войдите в систему");
        window.location.href = 'log_in.html';
        return;
    }

    const startDateStr = document.getElementById('start_date').value;
    const endDateStr = document.getElementById('end_date').value;

    if (!startDateStr || !endDateStr) {
        alert('Выберите доступные даты бронирования.');
        return;
    }

    const days = calculateDaysDifference(startDateStr, endDateStr);

    // 00:00 МСК выбранных дат → UTC ISO ("...Z"), без зависимости от таймзоны браузера
    const startUtcIso = moscowDateStrToUtcIso(startDateStr);
    const endUtcIso = moscowDateStrToUtcIso(endDateStr);

    const bookingRequest = {
        UserUid: userUid,
        InstrumentId: currentInstrument.id,
        RoomId: null,
        StartTime: startUtcIso,
        EndTime: endUtcIso,
    };

    const startDisplay = { date: startDateStr, time: '00:00' };
    const endDisplay = { date: endDateStr, time: '00:00' };

    const discountPercent = parseInt(localStorage.getItem('userDiscount') || '0');
    const hasDiscount = discountPercent > 0;
    const discountedDailyPrice = hasDiscount
        ? Math.round(currentInstrument.price * (100 - discountPercent) / 100)
        : currentInstrument.price;

    const displayData = {
        bookingId: null,
        orderId: null,
        itemType: "Instrument",
        instrumentId: currentInstrument.id,
        instrumentName: currentInstrument.name,
        image: currentInstrument.image,
        startDate: startDisplay.date,
        startTime: startDisplay.time,
        endDate: endDisplay.date,
        endTime: endDisplay.time,
        bookingDate: new Date().toISOString(),
        days: days,
        dailyPrice: discountedDailyPrice,
        originalDailyPrice: currentInstrument.price,
        totalPrice: discountPercent > 0
            ? Math.round(days * currentInstrument.price * (100 - discountPercent) / 100)
            : days * currentInstrument.price,
        originalTotal: days * currentInstrument.price,
        discountPercent: discountPercent
    };

    sessionStorage.setItem('pendingBookingRequest', JSON.stringify(bookingRequest));
    sessionStorage.setItem('currentBooking', JSON.stringify(displayData));
    window.location.href = 'order.html';
}

function saveBookingData(bookingData) {
    const userData = JSON.parse(localStorage.getItem('userData') || '{}');
    const userEmail = userData.email;

    if (!userEmail) {
        alert("Ошибка: Пользователь не определен. Пожалуйста, войдите в систему.");
        return;
    }

    const storageKey = `bookingHistory_${userEmail}`;
    let bookingHistory = JSON.parse(localStorage.getItem(storageKey) || '[]');
    bookingHistory.push(bookingData);
    localStorage.setItem(storageKey, JSON.stringify(bookingHistory));
}

function initNavigation() {
    const menuItems = document.querySelectorAll('.menu__item, .footer_menu__item');
    menuItems.forEach(item => {
        item.addEventListener('click', function (e) {
            const href = this.getAttribute('href');
            if (href && href !== '#' && !href.startsWith('javascript')) {
                return;
            }
            e.preventDefault();
            const page = this.textContent.trim().toLowerCase();
            navigateToPage(page);
        });
    });
}

function navigateToPage(page) {
    const pageMap = {
        'главная': 'index.html',
        'бронирование': 'index.html',
        'мои бронирования': 'my_bookings.html',
        'абонементы': 'subscription_plans.html',
        'цены': 'prices.html',
        'контакты': 'contacts.html',
        'профиль': 'profile.html',
        'каталог инструментов': 'instruments_catalog.html'
    };
    const url = pageMap[page] || 'index.html';
    window.location.href = url;
}

function calculateDaysDifference(startDateStr, endDateStr) {
    const startUtcMs = moscowDateStrToUtcMs(startDateStr);
    const endUtcMs = moscowDateStrToUtcMs(endDateStr);
    const difference = endUtcMs - startUtcMs;
    const days = Math.round(difference / 86400000);
    return days > 0 ? days : 1;
}

function updatePageTitle(instrumentName) {
    document.title = `${instrumentName} - Аренда | Музыкальная студия`;
}

function showInstrumentNotFound() {
    const main = document.querySelector('.main') || document.body;
    main.innerHTML = `
        <div style="text-align: center; padding: 50px;">
            <h2>Инструмент не найден</h2>
            <p>Возможно, он был удален или ссылка некорректна.</p>
            <button onclick="location.href='instruments_catalog.html'" 
                    style="padding: 10px 20px; background: #007bff; color: white; border: none; border-radius: 4px; cursor: pointer;">
                Вернуться в каталог
            </button>
        </div>
    `;
}