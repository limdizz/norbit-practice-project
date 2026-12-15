// ===== КОНСТАНТЫ ТАЙМЗОНЫ (МСК / UTC+3) =====
const MOSCOW_TZ = 'Europe/Moscow';
const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000;

/**
 * Возвращает текущие компоненты московского времени, не зависящие от TZ браузера.
 */
function getNowMoscowParts() {
    const msk = new Date(Date.now() + MOSCOW_OFFSET_MS);
    return {
        year: msk.getUTCFullYear(),
        month: msk.getUTCMonth() + 1,
        day: msk.getUTCDate(),
        hours: msk.getUTCHours(),
        minutes: msk.getUTCMinutes(),
        dayOfWeek: msk.getUTCDay()
    };
}

/**
 * Возвращает режим работы студии для указанной московской даты (год, месяц 1-12, день).
 */
function getStudioWorkingHoursForMoscowDate(year, month, day) {
    const dow = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    const isWeekend = dow === 0 || dow === 6;
    return {
        openHour: isWeekend ? 11 : 10,
        closeHour: isWeekend ? 21 : 22
    };
}

/**
 * Московские компоненты → UTC-миллисекунды (epoch ms).
 */
function moscowPartsToUtcMs(year, month, day, hour = 0, minute = 0) {
    return Date.UTC(year, month - 1, day, hour, minute, 0, 0) - MOSCOW_OFFSET_MS;
}

/**
 * Московские компоненты → ISO-строка UTC с суффиксом "Z".
 */
function moscowPartsToUtcIso(year, month, day, hour = 0, minute = 0) {
    return new Date(moscowPartsToUtcMs(year, month, day, hour, minute)).toISOString();
}

document.addEventListener('DOMContentLoaded', function () {
    console.log('Страница помещения загружается...');
    initializePage();
});

let currentRoom = null;
let roomEquipment = [];
let allEquipment = [];

// Занятые интервалы для текущего помещения (для отключения конфликтных слотов)
let roomBookings = [];
let roomBookingsLoaded = false;
let isUpdatingTimeSelect = false;
let roomBaseStatusHTML = '';

// Выбранное дополнительное оборудование
let selectedAdditionalEquipment = [];

function setRoomBookButtonState(enabled, statusText) {
    const btn = document.getElementById('book_button');
    if (!btn) return;

    if (!enabled) {
        btn.disabled = true;
        btn.style.opacity = '0.5';
        btn.style.cursor = 'not-allowed';
        const statusEl = document.getElementById('room-status');
        if (statusEl) {
            statusEl.innerHTML = statusText || '<span style="color:#e44d26">Занято на выбранное время</span>';
        }
    } else {
        btn.disabled = false;
        btn.style.opacity = '1';
        btn.style.cursor = 'pointer';
        const statusEl = document.getElementById('room-status');
        if (statusEl) {
            statusEl.innerHTML = roomBaseStatusHTML || '';
        }
    }
}

function isRoomSelectionConflicting() {
    if (!roomBookingsLoaded) return false;
    if (!Array.isArray(roomBookings) || roomBookings.length === 0) return false;

    const dateStr = document.getElementById('booking_date')?.value;
    const timeStr = document.getElementById('booking_time')?.value;
    const hoursStr = document.getElementById('booking_hours')?.value;

    if (!dateStr || !timeStr || !hoursStr) return true;

    const [day, month, year] = dateStr.split('.').map(Number);
    const [bookingHour, bookingMinute] = timeStr.split(':').map(Number);
    const hours = parseInt(hoursStr);
    if (Number.isNaN(day) || Number.isNaN(month) || Number.isNaN(year)) return true;
    if (Number.isNaN(bookingHour) || Number.isNaN(bookingMinute)) return true;
    if (Number.isNaN(hours) || hours <= 0) return true;

    // Считаем интервал кандидата строго в UTC от московского времени
    const startCandidateMs = moscowPartsToUtcMs(year, month, day, bookingHour, bookingMinute);
    const endCandidateMs = startCandidateMs + hours * 3600000;

    if (startCandidateMs >= endCandidateMs) return true;

    return roomBookings.some(b => {
        const bStartMs = new Date(b.startTime ?? b.StartTime).getTime();
        const bEndMs = new Date(b.endTime ?? b.EndTime).getTime();
        if (Number.isNaN(bStartMs) || Number.isNaN(bEndMs)) return false;
        return startCandidateMs < bEndMs && endCandidateMs > bStartMs;
    });
}

function updateRoomBookButtonBySelection() {
    const dateStr = document.getElementById('booking_date')?.value;
    const timeStr = document.getElementById('booking_time')?.value;
    const hoursStr = document.getElementById('booking_hours')?.value;

    if (!dateStr || !timeStr || !hoursStr) {
        setRoomBookButtonState(false, 'Выберите дату и время');
        return;
    }

    const timeSelect = document.getElementById('booking_time');
    if (timeSelect && timeSelect.selectedOptions && timeSelect.selectedOptions.length > 0) {
        const opt = timeSelect.selectedOptions[0];
        if (opt && opt.disabled) {
            setRoomBookButtonState(false, 'Выбранное время занято');
            return;
        }
    }

    const conflicts = isRoomSelectionConflicting();
    if (conflicts) {
        setRoomBookButtonState(false, 'Занято на выбранное время');
    } else {
        setRoomBookButtonState(true);
    }
}

const roomTypesMap = {
    1: {
        name: "Лаунж-зона",
        price: 1000,
        desc: "Уютная зона отдыха с мягкой мебелью, баром и расслабляющей атмосферой. Идеально для перерывов между репетициями.",
        features: ["Мягкие диваны", "Wi-Fi", "Барная стойка", "TV", "Игровая приставка"]
    },
    2: {
        name: "Студия звукозаписи",
        price: 1000,
        desc: "Профессионально акустически подготовленное помещение для записи вокала и инструментов. Топовое оборудование.",
        features: ["Звукоизоляция", "Микрофонный парк", "Мониторная линия", "Кондиционер"]
    },
    3: {
        name: "Репетиционный зал",
        price: 750,
        desc: "Просторный зал для репетиций музыкальных групп. Полный комплект бэклайна.",
        features: ["Ударная установка", "Гитарные стеки", "Линия вокала", "Зеркала"]
    }
};

function initializePage() {
    loadRoomData();
    initDateSelect();
    initTimeSelect();
    initDurationSelect();
    initNavigation();
}

async function loadRoomData() {
    const roomId = getRoomIdFromURL();
    console.log('Загружаем помещение ID:', roomId);

    if (!roomId) {
        showNotFound();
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

        const response = await fetch(`https://localhost:7123/api/Rooms/${roomId}`);
        if (!response.ok) throw new Error('Помещение не найдено');

        const apiData = await response.json();
        currentRoom = mapApiDataToUi(apiData);

        renderRoomDetails(currentRoom);
        updatePageTitle(currentRoom.name);
        updateBookingButton();
        calculatePrice();

        try {
            const bookingsResp = await fetch(`https://localhost:7123/api/BookingsAdvanced/byRoom/${currentRoom.id}`);
            if (bookingsResp.ok) {
                roomBookings = await bookingsResp.json();
                roomBookingsLoaded = true;
            }
        } catch (e) {
            console.warn('Не удалось загрузить бронирования для проверки слотов:', e);
        }

        await loadRoomEquipment(roomId);
        await loadAllEquipment();

        const dateSelect = document.getElementById('booking_date');
        if (dateSelect && dateSelect.value) {
            updateTimeSelect(dateSelect.value);
        }

    } catch (error) {
        console.error('Ошибка:', error);
        showNotFound();
    }
}

function mapApiDataToUi(item) {
    const typeInfo = roomTypesMap[item.roomTypeId] || {
        name: "Помещение", price: 0, desc: "Нет описания", features: []
    };

    const savedImage = sessionStorage.getItem('selectedRoomImage');
    sessionStorage.removeItem('selectedRoomImage');

    return {
        id: item.roomId,
        name: item.name,
        typeId: item.roomTypeId,
        category: typeInfo.name,
        price: typeInfo.price,
        description: typeInfo.desc,
        features: typeInfo.features,
        isFree: item.isFree,
        image: savedImage || getRoomImage(item.roomTypeId)
    };
}

function getRoomImage(typeId) {
    switch (typeId) {
        case 1: return "img/rooms/lounge/lounge.jpeg";
        case 2: return "img/rooms/studios/studio.jpeg";
        case 3: return "img/rooms/rehearsal_rooms/rehearsal_room.jpeg";
        default: return "img/file_not_found.png";
    }
}

function getRoomIdFromURL() {
    const urlParams = new URLSearchParams(window.location.search);
    const id = urlParams.get('id');
    return id ? parseInt(id) : null;
}

async function loadRoomEquipment(roomId) {
    try {
        const response = await fetch(`https://localhost:7123/api/RoomEquipments/byRoom/${roomId}`);

        if (!response.ok) {
            roomEquipment = [];
            renderRoomEquipmentList();
            return;
        }

        const roomEquipmentLinks = await response.json();

        if (!roomEquipmentLinks || roomEquipmentLinks.length === 0) {
            roomEquipment = [];
            renderRoomEquipmentList();
            return;
        }

        const equipmentPromises = roomEquipmentLinks.map(async (link) => {
            try {
                const eqResponse = await fetch(`https://localhost:7123/api/Equipments/${link.equipmentId}`);
                if (eqResponse.ok) {
                    const equipment = await eqResponse.json();
                    equipment.quantity = link.quantity || 1;
                    return equipment;
                }
            } catch (e) {
                console.warn(`Не удалось загрузить оборудование ID=${link.equipmentId}`, e);
            }
            return null;
        });

        const equipmentDetails = await Promise.all(equipmentPromises);
        roomEquipment = equipmentDetails.filter(eq => eq !== null);
        renderRoomEquipmentList();

    } catch (error) {
        console.error('Ошибка при загрузке оборудования помещения:', error);
        roomEquipment = [];
        renderRoomEquipmentList();
    }
}

function renderRoomEquipmentList() {
    const equipmentList = document.getElementById('room-equipment');
    if (!equipmentList) return;

    if (!roomEquipment || roomEquipment.length === 0) {
        equipmentList.innerHTML = '<li>Нет оборудования в комплекте</li>';
        return;
    }

    equipmentList.innerHTML = roomEquipment
        .map(eq => `<li>${escapeHtml(eq.name)} — ${eq.category || ''}</li>`)
        .join('');
}

async function loadAllEquipment() {
    try {
        const response = await fetch('https://localhost:7123/api/Equipments');
        if (!response.ok) throw new Error('Ошибка загрузки оборудования');

        const allEq = await response.json();

        const roomEquipmentIds = roomEquipment.map(eq => eq.equipmentId);
        allEquipment = allEq.filter(eq =>
            eq.isRentable && !roomEquipmentIds.includes(eq.equipmentId)
        );

        renderAdditionalEquipmentList();

    } catch (error) {
        console.error('Ошибка при загрузке списка оборудования:', error);
        allEquipment = [];
    }
}

function renderAdditionalEquipmentList() {
    const container = document.getElementById('additional-equipment-container');
    if (!container) return;

    if (!allEquipment || allEquipment.length === 0) {
        container.innerHTML = '<p class="no-equipment">Нет доступного дополнительного оборудования</p>';
        return;
    }

    container.innerHTML = `
        <h4>Дополнительное оборудование (за отдельную плату):</h4>
        <div class="additional-equipment-list">
            ${allEquipment.map(eq => `
                <label class="equipment-checkbox">
                    <input type="checkbox" 
                           data-id="${eq.equipmentId}" 
                           data-name="${escapeHtml(eq.name)}"
                           data-price="${eq.rentalPrice}"
                           data-category="${escapeHtml(eq.category || '')}">
                    <span>${escapeHtml(eq.name)}</span>
                    <span class="equipment-price">+${eq.rentalPrice} ₽</span>
                </label>
            `).join('')}
        </div>
    `;

    container.querySelectorAll('input[type="checkbox"]').forEach(checkbox => {
        checkbox.addEventListener('change', () => {
            updateSelectedEquipment();
            calculatePrice();
        });
    });
}

function updateSelectedEquipment() {
    selectedAdditionalEquipment = [];

    document.querySelectorAll('#additional-equipment-container input[type="checkbox"]:checked').forEach(checkbox => {
        selectedAdditionalEquipment.push({
            equipmentId: parseInt(checkbox.dataset.id),
            name: checkbox.dataset.name,
            price: parseFloat(checkbox.dataset.price),
            category: checkbox.dataset.category
        });
    });
}

function getAdditionalEquipmentTotal() {
    return selectedAdditionalEquipment.reduce((sum, eq) => sum + eq.price, 0);
}

function initDateSelect() {
    const dateSelect = document.getElementById('booking_date');
    if (!dateSelect) return;

    dateSelect.innerHTML = '';
    // Формируем список из 30 календарных дней относительно текущей даты в МСК
    const nowMsk = getNowMoscowParts();
    const baseUtcMidnight = Date.UTC(nowMsk.year, nowMsk.month - 1, nowMsk.day);

    for (let i = 0; i < 30; i++) {
        const d = new Date(baseUtcMidnight + i * 86400000);
        const day = String(d.getUTCDate()).padStart(2, '0');
        const month = String(d.getUTCMonth() + 1).padStart(2, '0');
        const year = d.getUTCFullYear();
        const dateString = `${day}.${month}.${year}`;

        const option = document.createElement('option');
        option.value = dateString;
        option.textContent = dateString;

        if (i === 0) {
            option.selected = true;
        }

        dateSelect.appendChild(option);
    }

    dateSelect.addEventListener('change', function () {
        updateTimeSelect(this.value);
    });

    updateTimeSelect(dateSelect.value);
}

function initTimeSelect() {
    const timeSelect = document.getElementById('booking_time');
    if (timeSelect) {
        timeSelect.addEventListener('change', function () {
            if (isUpdatingTimeSelect) return;
            validateDuration();
            calculatePrice();

            const dateSelect = document.getElementById('booking_date');
            if (dateSelect && dateSelect.value) {
                isUpdatingTimeSelect = true;
                updateTimeSelect(dateSelect.value);
                isUpdatingTimeSelect = false;
            }
        });
    }
}

function updateTimeSelect(selectedDate) {
    const timeSelect = document.getElementById('booking_time');
    if (!timeSelect) return;

    const nowMsk = getNowMoscowParts();
    const [day, month, year] = selectedDate.split('.').map(Number);
    const isToday = (year === nowMsk.year && month === nowMsk.month && day === nowMsk.day);

    // Режим работы студии в МСК: будни 10:00–22:00, выходные 11:00–21:00
    const { openHour: startHour, closeHour: closingHour } = getStudioWorkingHoursForMoscowDate(year, month, day);
    const endHour = closingHour - 1;

    const bookBtn = document.getElementById('book_button');
    const preserveValue = timeSelect.value;

    function buildTimeOptions({ disableConflicts }) {
        timeSelect.innerHTML = '';

        let firstEnabledValue = null;
        let selectedValue = null;

        for (let hour = startHour; hour <= endHour; hour++) {
            // Сравниваем с текущим часом по МСК
            if (isToday && hour <= nowMsk.hours) {
                continue;
            }

            const hourString = String(hour).padStart(2, '0') + ':00';
            const option = document.createElement('option');
            option.value = hourString;
            option.textContent = hourString;

            const rawSelectedDuration = parseInt(document.getElementById('booking_hours')?.value) || 1;
            const maxHoursForThisStart = Math.min(Math.max(closingHour - hour, 1), 5);
            const durationForThisStart = Math.min(rawSelectedDuration, maxHoursForThisStart);

            let disabledByConflict = false;
            if (disableConflicts && roomBookingsLoaded && Array.isArray(roomBookings) && roomBookings.length > 0) {
                const startCandidateMs = moscowPartsToUtcMs(year, month, day, hour, 0);
                const endCandidateMs = startCandidateMs + durationForThisStart * 3600000;

                disabledByConflict = roomBookings.some(b => {
                    const bStartMs = new Date(b.startTime ?? b.StartTime).getTime();
                    const bEndMs = new Date(b.endTime ?? b.EndTime).getTime();
                    if (Number.isNaN(bStartMs) || Number.isNaN(bEndMs)) return false;
                    return startCandidateMs < bEndMs && endCandidateMs > bStartMs;
                });
            }

            if (disabledByConflict) {
                option.disabled = true;
                option.textContent = `${hourString} (занято)`;
            } else {
                if (firstEnabledValue === null) firstEnabledValue = hourString;
                if (preserveValue && preserveValue === hourString) selectedValue = hourString;
            }

            timeSelect.appendChild(option);
        }

        if (firstEnabledValue === null) {
            const option = document.createElement('option');
            option.value = '';
            option.textContent = isToday ? 'На сегодня времени нет' : 'На выбранную дату нет свободных слотов';
            option.disabled = true;
            option.selected = true;
            timeSelect.appendChild(option);

            if (bookBtn) {
                bookBtn.disabled = true;
                bookBtn.style.opacity = '0.5';
                bookBtn.style.cursor = 'not-allowed';
            }
            return false;
        }

        if (selectedValue) {
            timeSelect.value = selectedValue;
        } else {
            timeSelect.value = firstEnabledValue;
        }

        if (bookBtn) {
            bookBtn.disabled = false;
            bookBtn.style.opacity = '1';
            bookBtn.style.cursor = 'pointer';
        }

        return true;
    }

    if (!buildTimeOptions({ disableConflicts: false })) return;
    validateDuration();

    const chosenAfterPass1 = timeSelect.value;
    const success = buildTimeOptions({ disableConflicts: true });
    if (!success) return;

    if (timeSelect.value !== chosenAfterPass1) {
        validateDuration();
        const chosenAfterPass2 = timeSelect.value;
        buildTimeOptions({ disableConflicts: true });
        timeSelect.value = chosenAfterPass2;
        validateDuration();
    }

    updateRoomBookButtonBySelection();
}

function initDurationSelect() {
    const hoursSelect = document.getElementById('booking_hours');
    if (hoursSelect) {
        hoursSelect.addEventListener('change', function () {
            if (isUpdatingTimeSelect) return;
            validateDuration();
            calculatePrice();

            const dateSelect = document.getElementById('booking_date');
            if (dateSelect && dateSelect.value) {
                isUpdatingTimeSelect = true;
                updateTimeSelect(dateSelect.value);
                isUpdatingTimeSelect = false;
            }
        });

        validateDuration();
    }
}

function validateDuration() {
    const dateStr = document.getElementById('booking_date')?.value;
    const timeStr = document.getElementById('booking_time')?.value;
    const hoursSelect = document.getElementById('booking_hours');

    if (!dateStr || !timeStr || !hoursSelect) return;

    const [day, month, year] = dateStr.split('.').map(Number);
    const [bookingHour, bookingMinute] = timeStr.split(':').map(Number);

    const { closeHour: closingHour } = getStudioWorkingHoursForMoscowDate(year, month, day);
    let maxHours = closingHour - bookingHour;

    if (bookingMinute > 0) {
        maxHours--;
    }

    maxHours = Math.min(maxHours, 5);
    maxHours = Math.max(maxHours, 1);

    updateHoursOptions(maxHours, parseInt(hoursSelect.value));
    updateRoomBookButtonBySelection();
}

function updateHoursOptions(maxHours, currentValue) {
    const hoursSelect = document.getElementById('booking_hours');
    if (!hoursSelect) return;

    const oldValue = currentValue || parseInt(hoursSelect.value);
    hoursSelect.innerHTML = '';

    for (let i = 1; i <= maxHours; i++) {
        const option = document.createElement('option');
        option.value = i;
        option.textContent = `${i} час${getHoursTextEnding(i)}`;
        hoursSelect.appendChild(option);
    }

    if (oldValue <= maxHours) {
        hoursSelect.value = oldValue;
    } else {
        hoursSelect.value = maxHours;
    }
}

function getHoursTextEnding(hours) {
    if (hours === 1) return '';
    if (hours >= 2 && hours <= 4) return 'а';
    return 'ов';
}

function calculatePrice() {
    if (!currentRoom) return;

    const discountPercent = parseInt(localStorage.getItem('userDiscount') || '0');
    const hoursSelect = document.getElementById('booking_hours');
    const hours = hoursSelect ? parseInt(hoursSelect.value) : 1;

    const hasDiscount = discountPercent > 0;

    const roomTotal = hasDiscount
        ? Math.round(hours * currentRoom.price * (100 - discountPercent) / 100)
        : hours * currentRoom.price;
    const equipmentTotal = getAdditionalEquipmentTotal();
    const discountedEquipmentTotal = hasDiscount
        ? Math.round(equipmentTotal * (100 - discountPercent) / 100)
        : equipmentTotal;
    const total = roomTotal + discountedEquipmentTotal;

    const discountedUnitPrice = hasDiscount
        ? Math.round(currentRoom.price * (100 - discountPercent) / 100)
        : currentRoom.price;

    const totalEl = document.getElementById('total-price');
    if (totalEl) {
        if (hasDiscount) {
            const originalTotal = (hours * currentRoom.price) + equipmentTotal;
            totalEl.innerHTML = `
            <span class="original-price">${originalTotal} ₽</span>
            <b class="final-price" style="margin-left: 5px;">${total} ₽</b>
            <div class="discount-info">Скидка ${discountPercent}%</div>
            `;
        } else {
            totalEl.textContent = `${total} ₽`;
        }
    }

    const priceDisplay = document.getElementById('room-price-display');
    if (priceDisplay) {
        if (hasDiscount) {
            priceDisplay.innerHTML = `
                <span style="text-decoration: line-through; color: #888; font-size: 0.85em; font-weight: normal; margin-right: 5px;">
                ${currentRoom.price} ₽
                </span> 
                <b class="discounted-price">${discountedUnitPrice} ₽ / час</b>
            `;
        } else {
            priceDisplay.textContent = `${currentRoom.price} ₽ / час`;
        }
    }
}

function updateBookingButton() {
    const btn = document.getElementById('book_button');
    if (btn) {
        const newBtn = btn.cloneNode(true);
        btn.parentNode.replaceChild(newBtn, btn);
        newBtn.addEventListener('click', handleBooking);
    }
}

async function handleBooking() {
    if (!currentRoom) return;

    const dateStr = document.getElementById('booking_date').value;
    const timeStr = document.getElementById('booking_time').value;
    const hoursSelect = document.getElementById('booking_hours');
    const hours = parseInt(hoursSelect.value);

    const userData = JSON.parse(localStorage.getItem('userData') || '{}');
    const userUid = userData.userUid || userData.uid;

    if (!userData.email) {
        alert("Пожалуйста, войдите в систему для бронирования.");
        window.location.href = 'log_in.html';
        return;
    }

    const [day, month, year] = dateStr.split('.').map(Number);
    const [bookingHour, bookingMinute] = timeStr.split(':').map(Number);

    // Выбранные дату и время (МСК) конвертируем строго в UTC-ISO
    const startUtcMs = moscowPartsToUtcMs(year, month, day, bookingHour, bookingMinute);
    const endUtcMs = startUtcMs + hours * 3600000;

    if (startUtcMs < Date.now()) {
        alert("Нельзя забронировать помещение на прошедшее время.");
        return;
    }

    const startTimeIso = new Date(startUtcMs).toISOString();
    const endTimeIso = new Date(endUtcMs).toISOString();

    const selectedEquipmentIds = [...new Set(selectedAdditionalEquipment.map(eq => eq.equipmentId))];

    const bookingRequest = {
        UserUid: userUid,
        RoomId: currentRoom.id,
        InstrumentId: null,
        StartTime: startTimeIso,
        EndTime: endTimeIso,
        SelectedEquipment: selectedEquipmentIds
    };

    const discountPercent = parseInt(localStorage.getItem('userDiscount') || '0');
    const hasDiscount = discountPercent > 0;

    const equipmentTotal = getAdditionalEquipmentTotal();
    const discountedEquipmentTotal = hasDiscount
        ? Math.round(equipmentTotal * (100 - discountPercent) / 100)
        : equipmentTotal;

    const displayData = {
        bookingId: null,
        orderId: null,
        itemId: currentRoom.id,
        instrumentName: currentRoom.name,
        itemName: currentRoom.name,
        itemType: 'Room',
        image: currentRoom.image,
        date: dateStr,
        time: timeStr,
        hours: hours,
        pricePerHour: hasDiscount
            ? Math.round(currentRoom.price * (100 - discountPercent) / 100)
            : currentRoom.price,
        originalPricePerHour: currentRoom.price,
        roomTotal: hasDiscount
            ? Math.round(hours * currentRoom.price * (100 - discountPercent) / 100)
            : hours * currentRoom.price,
        equipmentTotal: equipmentTotal,
        totalPrice: (hasDiscount
            ? Math.round(hours * currentRoom.price * (100 - discountPercent) / 100)
            : hours * currentRoom.price) + discountedEquipmentTotal,
        originalTotal: (hours * currentRoom.price) + equipmentTotal,
        discountPercent: discountPercent,
        selectedEquipment: selectedAdditionalEquipment,
        bookingDate: new Date().toISOString()
    };

    sessionStorage.setItem('pendingBookingRequest', JSON.stringify(bookingRequest));
    sessionStorage.setItem('currentBooking', JSON.stringify(displayData));
    window.location.href = 'order.html';
}

function renderRoomDetails(room) {
    const img = document.getElementById('room-image');
    if (img) {
        img.src = room.image;
        img.alt = room.name;
    }

    setText('room-category', room.category);
    setText('room-name', room.name);
    setText('room-desc', room.description);
    setText('room-price-display', `${room.price} ₽ / час`);

    const featuresList = document.getElementById('room-features');
    if (featuresList) {
        featuresList.innerHTML = room.features
            .map(f => `<li>${escapeHtml(f)}</li>`)
            .join('');
    }

    const statusEl = document.getElementById('room-status');
    const btn = document.getElementById('book_button');
    if (statusEl) {
        if (!room.isFree) {
            statusEl.innerHTML = '<span class="status-busy">Временно занято</span>';
            roomBaseStatusHTML = statusEl.innerHTML;

            if (btn) {
                btn.disabled = true;
                btn.style.background = '#ccc';
            }
        } else {
            statusEl.innerHTML = '<span class="status-free">Свободно для бронирования</span>';
            roomBaseStatusHTML = statusEl.innerHTML;
        }
    }
}

function setText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
}

function updatePageTitle(name) {
    document.title = `${name} - Бронирование помещения`;
}

function showNotFound() {
    document.querySelector('.main').innerHTML = '<h2 style="text-align:center; margin-top:50px;">Помещение не найдено</h2>';
}

function initNavigation() {
    const menuItems = document.querySelectorAll('.menu__item, .footer_menu__item');
    menuItems.forEach(item => {
        item.addEventListener('click', function (e) {
            const href = this.getAttribute('href');
            if (href && href !== '#' && !href.startsWith('javascript')) return;
            e.preventDefault();
            if (href) window.location.href = href;
        });
    });
}

function escapeHtml(str) {
    if (!str) return '';
    return str
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}