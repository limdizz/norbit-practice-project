// ===== КОНСТАНТЫ ТАЙМЗОНЫ (МСК / UTC+3) =====
const MOSCOW_TZ = 'Europe/Moscow';
const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000;

function getMoscowParts(isoString) {
    if (!isoString) return null;
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return null;
    const msk = new Date(d.getTime() + MOSCOW_OFFSET_MS);
    return {
        year: msk.getUTCFullYear(),
        month: msk.getUTCMonth() + 1,
        day: msk.getUTCDate(),
        hours: msk.getUTCHours(),
        minutes: msk.getUTCMinutes(),
        seconds: msk.getUTCSeconds()
    };
}

function formatMoscowDate(isoString) {
    const p = getMoscowParts(isoString);
    if (!p) return '';
    return `${String(p.day).padStart(2, '0')}.${String(p.month).padStart(2, '0')}.${p.year}`;
}

function formatMoscowTime(isoString) {
    const p = getMoscowParts(isoString);
    if (!p) return '';
    return `${String(p.hours).padStart(2, '0')}:${String(p.minutes).padStart(2, '0')}`;
}

function formatMoscowDateTime(isoString) {
    if (!isoString) return '';
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return '';
    return d.toLocaleString('ru-RU', { timeZone: MOSCOW_TZ });
}

document.addEventListener('DOMContentLoaded', async function () {
    const userInfoDiv = document.getElementById('user-info');
    const bookingContainerCurrent = document.getElementById('booking-content-current');
    const bookingContainerArchive = document.getElementById('booking-content-archive');
    const clearBtn = document.getElementById('clear-history');
    const profileBookingsSection = document.getElementById('profile-bookings-section');
    const profileNotificationsSection = document.getElementById('profile-notifications-section');

    const isLoggedIn = localStorage.getItem('isLoggedIn') === 'true';
    const userData = JSON.parse(localStorage.getItem('userData') || '{}');
    const adminControls = document.getElementById('admin-controls');
    const isStaff = localStorage.getItem('isStaff') === 'true';
    const userId = userData.userUid || userData.uid;

    // Для администратора скрываем блоки, связанные с бронированиями
    if (isStaff && profileBookingsSection) {
        profileBookingsSection.style.display = 'none';
    }

    if (!isLoggedIn) {
        if (userInfoDiv) userInfoDiv.innerHTML = '<p>Вы не авторизованы. <a href="log_in.html">Войти</a></p>';
        if (bookingContainerCurrent) bookingContainerCurrent.innerHTML = '';
        if (bookingContainerArchive) bookingContainerArchive.innerHTML = '';
        if (clearBtn) clearBtn.style.display = 'none';
        if (profileNotificationsSection) profileNotificationsSection.style.display = 'none';
        return;
    }

    // Загружаем актуальные данные из API
    loadBookingsFromAPI(userData, bookingContainerCurrent, bookingContainerArchive, clearBtn);

    // Загружаем уведомления (только для обычных пользователей)
    if (!isStaff && userId) {
        if (profileNotificationsSection) {
            profileNotificationsSection.style.display = 'block';
            await loadUserNotifications(userId);
        }
    }

    // Отображаем профиль пользователя
    renderUserProfile(userData, isStaff);
});

// Глобальная переменная для хранения актуальных бронирований
let currentBookings = [];

// Ключ для хранения маппинга изображений в localStorage
const ROOM_IMAGE_MAP_KEY = 'room_image_mapping';

function loadRoomImageMapping() {
    const saved = localStorage.getItem(ROOM_IMAGE_MAP_KEY);
    return saved ? JSON.parse(saved) : {};
}

function saveRoomImageMapping(mapping) {
    localStorage.setItem(ROOM_IMAGE_MAP_KEY, JSON.stringify(mapping));
}

function getRoomImageWithSync(roomTypeId, roomId, roomName) {
    let mapping = loadRoomImageMapping();

    if (mapping[roomId]) {
        return mapping[roomId];
    }

    const roomImageCollections = {
        1: [
            "img/rooms/lounge/lounge.jpeg",
            "img/rooms/lounge/lounge_2.jpeg",
            "img/rooms/lounge/lounge_3.jpeg"
        ],
        2: [
            "img/rooms/studios/studio.jpeg",
            "img/rooms/studios/studio_2.jpeg",
            "img/rooms/studios/studio_3.jpeg",
        ],
        3: [
            "img/rooms/rehearsal_rooms/rehearsal_room.jpeg",
            "img/rooms/rehearsal_rooms/rehearsal_room_2.jpeg",
            "img/rooms/rehearsal_rooms/rehearsal_room_3.jpeg"
        ]
    };

    const images = roomImageCollections[roomTypeId];
    if (!images || images.length === 0) {
        return 'img/rooms/default_room.jpg';
    }

    let index = 0;
    const numberMatch = roomName.match(/\d+$/);
    if (numberMatch) {
        const num = parseInt(numberMatch[0], 10);
        index = (num - 1) % images.length;
    } else {
        index = roomId % images.length;
    }

    const selectedImage = images[index];
    mapping[roomId] = selectedImage;
    saveRoomImageMapping(mapping);

    return selectedImage;
}

// Загрузка бронирований из API
async function loadBookingsFromAPI(userData, currentContainer, archiveContainer, clearBtn) {
    const userId = userData.userUid;

    if (!userId) {
        renderBookings([], currentContainer, archiveContainer, clearBtn, userData);
        return;
    }

    try {
        const response = await fetch(`https://localhost:7123/api/BookingsAdvanced/userHistory/${userId}`);
        if (!response.ok) throw new Error('Ошибка загрузки бронирований');
        const userBookings = await response.json();

        let discountPercent = 0;
        try {
            const subResponse = await fetch(`https://localhost:7123/api/UserSubscriptionsAdvanced/active/${userId}`);
            if (subResponse.ok) {
                const activeSub = await subResponse.json();
                discountPercent = activeSub.plan?.discountPercentage || activeSub.discountPercentage || activeSub.Plan?.DiscountPercentage || 0;
                if (discountPercent > 0) {
                    localStorage.setItem('userDiscount', discountPercent);
                }
            } else if (subResponse.status === 404) {
                localStorage.setItem('userDiscount', '0');
            }
        } catch (e) {
            console.warn("Не удалось получить скидку: ", e);
        }

        const formattedBookings = await enrichBookingsWithDetails(userBookings, userData);
        currentBookings = formattedBookings;

        updateLocalStorage(userData, formattedBookings);
        renderBookings(formattedBookings, currentContainer, archiveContainer, clearBtn, userData);

    } catch (error) {
        console.error('Ошибка загрузки бронирований из API:', error);
        loadFromLocalStorage(userData, currentContainer, archiveContainer, clearBtn);
    }
}

async function enrichBookingsWithDetails(bookings, userData) {
    let instruments = [];
    let rooms = [];
    let roomTypes = [];
    let bookingEquipments = [];

    try {
        const [instrResponse, roomsResponse, roomTypesResponse, bookingEquipResponse] = await Promise.all([
            fetch('https://localhost:7123/api/Equipments'),
            fetch('https://localhost:7123/api/Rooms'),
            fetch('https://localhost:7123/api/RoomTypes'),
            fetch('https://localhost:7123/api/BookingEquipments')
        ]);

        if (instrResponse.ok) instruments = await instrResponse.json();
        if (roomsResponse.ok) rooms = await roomsResponse.json();
        if (roomTypesResponse.ok) roomTypes = await roomTypesResponse.json();
        if (bookingEquipResponse.ok) bookingEquipments = await bookingEquipResponse.json();
    } catch (error) {
        console.error('Ошибка загрузки справочников:', error);
    }

    const equipmentByBooking = {};
    bookingEquipments.forEach(eq => {
        if (!equipmentByBooking[eq.bookingUid]) {
            equipmentByBooking[eq.bookingUid] = [];
        }
        const equipment = instruments.find(i => i.equipmentId === eq.equipmentId);
        if (equipment) {
            const alreadyExists = equipmentByBooking[eq.bookingUid].some(e => e.id === equipment.equipmentId);
            if (!alreadyExists) {
                equipmentByBooking[eq.bookingUid].push({
                    id: equipment.equipmentId,
                    name: equipment.name,
                    price: equipment.rentalPrice || 0
                });
            }
        }
    });

    const roomTypePriceMap = {};
    roomTypes.forEach(type => {
        roomTypePriceMap[type.roomTypeId] = type.rentalPricePerHour || 0;
    });

    return bookings.map(booking => {
        const startDate = booking.startTime ? new Date(booking.startTime) : null;
        const endDate = booking.endTime ? new Date(booking.endTime) : null;

        let hours = 0;
        let days = 0;
        if (startDate && endDate && !Number.isNaN(startDate.getTime()) && !Number.isNaN(endDate.getTime())) {
            const diffMs = endDate.getTime() - startDate.getTime();
            hours = Math.ceil(diffMs / (1000 * 60 * 60));
            days = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
        }

        let roomName = '';
        let instrName = '';
        let roomImg = '';
        let instrImg = '';
        let originalTotal = 0;

        let pricePerHour = 0;
        let dailyPrice = 0;

        const extraEquipment = equipmentByBooking[booking.bookingUid] || [];

        if (booking.roomId) {
            const room = rooms.find(r => r.roomId === booking.roomId);
            if (room) {
                roomName = room.name || `Помещение #${room.roomId}`;
                pricePerHour = roomTypePriceMap[room.roomTypeId] || 1000;
                originalTotal += pricePerHour * hours;
                roomImg = getRoomImageWithSync(room.roomTypeId, room.roomId, roomName);
            }
        }

        if (booking.instrumentId) {
            const isInstrumentInExtra = extraEquipment.some(eq => eq.id === booking.instrumentId);
            if (!isInstrumentInExtra) {
                const instr = instruments.find(i => i.equipmentId === booking.instrumentId);
                if (instr) {
                    instrName = instr.name || `Инструмент #${instr.equipmentId}`;
                    dailyPrice = instr.rentalPrice || 600;
                    originalTotal += dailyPrice * days;
                    instrImg = instr.imageUrl;
                }
            }
        }

        let equipmentTotal = 0;
        const equipmentList = [];
        for (const eq of extraEquipment) {
            if (booking.instrumentId !== eq.id) {
                equipmentTotal += eq.price;
                equipmentList.push({
                    name: eq.name,
                    price: eq.price
                });
            }
        }
        originalTotal += equipmentTotal;

        let combinedName = '';
        if (roomName && instrName) {
            combinedName = `${roomName} + ${instrName}`;
        } else if (roomName) {
            combinedName = roomName;
        } else if (instrName) {
            combinedName = instrName;
        } else {
            combinedName = "Услуга";
        }

        if (equipmentList.length > 0) {
            const eqNames = equipmentList.map(eq => eq.name).join(', ');
            combinedName += ` + оборудование (${eqNames})`;
        }

        const finalImage = roomImg || instrImg || 'img/no-image.png';

        let finalPrice = (booking.totalSum !== undefined && booking.totalSum !== null && booking.totalSum > 0)
            ? booking.totalSum
            : originalTotal;

        let appliedDiscountPercent = 0;
        if (booking.subscriptionUsed === true && originalTotal > finalPrice && originalTotal > 0) {
            const rawDiscount = (1 - (finalPrice / originalTotal)) * 100;
            appliedDiscountPercent = Math.round(rawDiscount);

            if (appliedDiscountPercent > 30) {
                const recalculatedTotal = originalTotal - equipmentTotal;
                if (recalculatedTotal > 0 && recalculatedTotal > finalPrice) {
                    const recalculatedDiscount = Math.round((1 - (finalPrice / recalculatedTotal)) * 100);
                    if (recalculatedDiscount <= 20) {
                        appliedDiscountPercent = recalculatedDiscount;
                    }
                }
            }
        }

        return {
            bookingId: booking.bookingUid,
            orderId: booking.bookingUid ? booking.bookingUid.substring(0, 4).toUpperCase() : 'N/A',
            itemType: booking.roomId ? 'Room' : 'Instrument',
            itemName: combinedName,
            image: finalImage,
            totalPrice: finalPrice,
            originalTotal: originalTotal,
            discountPercent: appliedDiscountPercent,
            subscriptionUsed: booking.subscriptionUsed || false,
            status: booking.status,

            extraEquipment: equipmentList,
            equipmentTotal: equipmentTotal,

            pricePerHour: pricePerHour,
            dailyPrice: dailyPrice,

            // Сохраняем точные UTC-метки для корректного сравнения с Date.now()
            startTimeIso: booking.startTime || null,
            endTimeIso: booking.endTime || null,

            // Форматируем строго по московскому времени (МСК), независимо от TZ браузера
            date: booking.startTime ? formatMoscowDate(booking.startTime) : '',
            time: booking.startTime ? formatMoscowTime(booking.startTime) : '',
            startDate: booking.startTime ? formatMoscowDate(booking.startTime) : '',
            endDate: booking.endTime ? formatMoscowDate(booking.endTime) : '',
            startTime: booking.startTime ? formatMoscowTime(booking.startTime) : '',
            endTime: booking.endTime ? formatMoscowTime(booking.endTime) : '',
            hours: hours,
            days: days,
            bookingDate: booking.creationDate || new Date().toISOString()
        };
    });
}

function updateLocalStorage(userData, bookings) {
    const userEmail = userData.email;
    const storageKey = userEmail ? `bookingHistory_${userEmail}` : 'bookingHistory_guest';

    const localStorageBookings = bookings.map(b => ({
        bookingId: b.bookingId,
        orderId: b.orderId,
        itemType: b.itemType,
        itemName: b.itemName,
        instrumentName: b.itemName,
        startTimeIso: b.startTimeIso,
        endTimeIso: b.endTimeIso,
        startDate: b.startDate,
        endDate: b.endDate,
        startTime: b.startTime,
        endTime: b.endTime,
        date: b.date,
        time: b.time,
        hours: b.hours,
        days: b.days,
        dailyPrice: b.dailyPrice,
        pricePerHour: b.pricePerHour,
        totalPrice: b.totalPrice,
        originalTotal: b.originalTotal,
        discountPercent: b.discountPercent,
        status: b.status,
        bookingDate: b.bookingDate,
        image: b.image,
        extraEquipment: b.extraEquipment,
        equipmentTotal: b.equipmentTotal
    }));

    localStorage.setItem(storageKey, JSON.stringify(localStorageBookings));
}

function renderBookings(bookings, currentContainer, archiveContainer, clearBtn, userData) {
    if (!currentContainer || !archiveContainer) return;

    currentContainer.innerHTML = '';
    archiveContainer.innerHTML = '';

    if (!bookings.length) {
        currentContainer.innerHTML = `
            <div class="no-bookings">
                <p>У вас нет бронирований.</p>
                <a href="index.html" class="button">Перейти в каталог</a>
            </div>`;
        archiveContainer.innerHTML = `
            <div class="no-bookings">
                <p>Архив пуст.</p>
            </div>`;
        if (clearBtn) clearBtn.style.display = 'none';
        return;
    }

    if (clearBtn) clearBtn.style.display = 'inline-block';

    function getBookingEndMs(b) {
        // Приоритет — точная UTC-метка из API
        if (b.endTimeIso) {
            const endMs = new Date(b.endTimeIso).getTime();
            if (!Number.isNaN(endMs)) return endMs;
        }
        // Fallback для старых записей из localStorage (считаем МСК, +03:00)
        if (b.itemType === 'Room') {
            if (!b.date || !b.time || !b.hours) return null;
            const [day, month, year] = b.date.split('.').map(Number);
            const [hour, minute] = b.time.split(':').map(Number);
            const startUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0) - MOSCOW_OFFSET_MS;
            return startUtcMs + (b.hours || 1) * 3600000;
        } else {
            if (!b.endDate) return null;
            const [day, month, year] = b.endDate.split('.').map(Number);
            return Date.UTC(year, month - 1, day, 23, 59, 59) - MOSCOW_OFFSET_MS;
        }
    }

    function isActiveBooking(b) {
        if (b.status === 'cancelled') return false;
        if (b.status === 'completed') return false;
        const endMs = getBookingEndMs(b);
        if (endMs === null) return true;
        return endMs > Date.now();
    }

    const currentItems = [];
    const archiveItems = [];

    bookings.forEach(b => {
        if (isActiveBooking(b)) {
            currentItems.push(b);
        } else {
            archiveItems.push(b);
        }
    });

    archiveItems.sort((a, b) => {
        const endA = getBookingEndMs(a) || 0;
        const endB = getBookingEndMs(b) || 0;
        return endB - endA;
    });

    if (currentItems.length === 0) {
        currentContainer.innerHTML = `
            <div class="no-bookings">
                <p>Текущих бронирований нет.</p>
            </div>`;
    }

    if (archiveItems.length === 0) {
        archiveContainer.innerHTML = `
            <div class="no-bookings">
                <p>Архив пока пуст.</p>
            </div>`;
    }

    function renderCards(list, container, isArchive = false) {
        list.forEach(b => {
            const card = document.createElement('div');
            card.className = 'booking-card';
            card.dataset.id = b.bookingId;

            const name = b.itemName || 'Без названия';
            const image = b.image || 'img/no-image.png';

            let detailsHTML = '';

            if (b.itemType === 'Room') {
                detailsHTML = `
                    <p><strong>Номер заказа:</strong> ${b.orderId}</p>
                    <p><strong>Дата (МСК):</strong> ${b.date || b.startDate}</p>
                    <p><strong>Время начала (МСК):</strong> ${b.time || b.startTime || 'Не указано'}</p>
                    <p><strong>Длительность:</strong> ${b.hours} ч.</p>
                    <p><strong>Цена за час:</strong> ₽${b.pricePerHour}</p>
                `;
            } else {
                detailsHTML = `
                    <p><strong>Номер заказа:</strong> ${b.orderId}</p>
                    <p><strong>Период (МСК):</strong> ${b.startDate} – ${b.endDate}</p>
                    <p><strong>Длительность:</strong> ${b.days} дн.</p>
                    <p><strong>Цена за день:</strong> ₽${b.dailyPrice}</p>
                `;
            }

            let equipmentHTML = '';
            if (b.extraEquipment && b.extraEquipment.length > 0) {
                equipmentHTML = `
                    <div style="margin-top: 8px; padding-top: 5px; border-top: 1px solid #eee;">
                        <strong>Дополнительное оборудование:</strong>
                        <ul style="margin: 5px 0 0 0; padding-left: 20px; list-style: none;">
                            ${b.extraEquipment.map(eq => `
                                <li style="display: flex; justify-content: space-between; font-size: 0.85em;">
                                    <span>${escapeHtml(eq.name)}</span>
                                    <span class="equipment-price">+${eq.price} ₽</span>
                                </li>
                            `).join('')}
                        </ul>
                    </div>
                `;
            }

            const statusText = b.status === 'in progress' ? 'Активно' :
                b.status === 'completed' ? 'Завершено' :
                    b.status === 'cancelled' ? 'Отменено' : 'Неизвестно';
            const statusClass = b.status === 'in progress' ? 'status-active' :
                b.status === 'completed' ? 'status-completed' :
                    b.status === 'cancelled' ? 'status-cancelled' : '';

            let priceHtml = '';
            if (b.discountPercent > 0) {
                let totalWithEquipment = b.originalTotal;
                priceHtml = `
                    <span class="old-price-inline">₽${totalWithEquipment}</span>
                    <span class="total-price">₽${b.totalPrice}</span>
                    <span class="discount-info">✓ Абонемент −${b.discountPercent}%</span>
                `;
            } else {
                priceHtml = `<span class="total-price">₽${b.totalPrice}</span>`;
            }

            card.innerHTML = `
                ${b.status !== 'cancelled' && b.status !== 'completed' ?
                    `<button class="delete-booking" title="Отменить бронирование">✖</button>` : ''}
                <img src="${image}" alt="${name}" onerror="this.src='img/no-image.png'">
                <div class="booking-info">
                    <h4>${escapeHtml(name)}</h4>
                    <p style="font-size: 0.85em; color: #777;">ID: ${b.bookingId.substring(0, 8)}...</p>
                    <p><strong>Статус:</strong> <span class="status-badge ${statusClass}">${statusText}</span></p>
                    <p><strong>Оформлено (МСК):</strong> ${formatMoscowDateTime(b.bookingDate)}</p>
                    ${detailsHTML}
                    ${equipmentHTML}
                    <p style="margin-top: 10px; font-size: 1.1em;">
                        <strong>Итого:</strong> ${priceHtml}
                    </p>
                </div>`;

            container.appendChild(card);

            const deleteBtn = card.querySelector('.delete-booking');
            if (deleteBtn) {
                deleteBtn.addEventListener('click', async (e) => {
                    e.stopPropagation();
                    if (!confirm('Вы точно хотите отменить это бронирование?')) return;

                    const currentUserUid = userData.userUid || userData.uid;
                    if (!currentUserUid) {
                        alert('Не удалось определить пользователя. Войдите в систему заново.');
                        return;
                    }

                    try {
                        const response = await fetch(`https://localhost:7123/api/BookingsAdvanced/${b.bookingId}/user-cancel`, {
                            method: 'PUT',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ userUid: currentUserUid })
                        });

                        if (response.ok) {
                            alert('Бронирование отменено');
                            await loadBookingsFromAPI(userData, currentContainer, archiveContainer, clearBtn);
                        } else {
                            const errText = await response.text();
                            throw new Error(errText || 'Ошибка отмены');
                        }
                    } catch (error) {
                        console.error('Ошибка отмены:', error);
                        alert(error.message || 'Не удалось отменить бронирование');
                    }
                });
            }
        });
    }

    renderCards(currentItems, currentContainer, false);
    renderCards(archiveItems, archiveContainer, true);
}

function loadFromLocalStorage(userData, currentContainer, archiveContainer, clearBtn) {
    const userEmail = userData.email;
    const storageKey = userEmail ? `bookingHistory_${userEmail}` : 'bookingHistory_guest';
    const localStorageBookings = JSON.parse(localStorage.getItem(storageKey) || '[]');

    currentBookings = localStorageBookings;
    renderBookings(localStorageBookings, currentContainer, archiveContainer, clearBtn, userData);
}

async function renderUserProfile(userData, isStaff) {
    const userInfoDiv = document.getElementById('user-info');
    const userId = userData.userUid || userData.uid;
    const titleElement = document.getElementById('profile-title');

    if (!userInfoDiv) return;

    if (titleElement) {
        titleElement.textContent = isStaff
            ? 'Профиль администратора'
            : 'Профиль пользователя';
    }

    let userHTML = `
        <p><strong>Имя:</strong> ${userData.firstName || 'Пользователь'}</p>
        <p><strong>Фамилия:</strong> ${userData.lastName || 'Пользователь'}</p>
        <p><strong>Email:</strong> ${userData.email || 'Не указан'}</p>
    `;

    userHTML += `
    <hr>
    <p><strong>Режим:</strong> ${isStaff ? 'Администратор' : 'Пользователь'}</p>
`;

    if (isStaff) {
        userHTML += `
            <a href="admin_subscription_plans.html" class="button">Управление абонементами</a>
            <a href="admin_bookings.html" class="button">Управление бронированиями</a>
            <a href="admin_instruments.html" class="button">Управление инструментами</a>
            <a href="admin_rooms.html" class="button">Управление помещениями</a>
            <br><a href="log_out.html" class="button logout" style="margin-top:20px;">Выйти</a>
        `;
        userInfoDiv.innerHTML = userHTML;
        return;
    }

    try {
        const response = await fetch(`https://localhost:7123/api/UserSubscriptionsAdvanced/active/${userId}`);

        if (response.ok) {
            const sub = await response.json();
            const validDateRaw = sub.validUntil || sub.ValidUntil;
            const validDate = validDateRaw
                ? new Date(validDateRaw).toLocaleDateString('ru-RU', { timeZone: MOSCOW_TZ })
                : '';
            const sessions = sub.sessionsRemaining !== undefined ? sub.sessionsRemaining : sub.SessionsRemaining;
            const planName = sub.planName || sub.PlanName || (sub.plan ? (sub.plan.planName || sub.plan.PlanName) : 'Тариф');
            const discountPercent = sub.discountPercentage || 0;

            if (discountPercent > 0) {
                localStorage.setItem('userDiscount', discountPercent);
            }

            const discountInfo = discountPercent > 0
                ? `<p><strong>Скидка:</strong> <span style="color: black; font-weight: bold;">${discountPercent}%</span> на все бронирования</p>`
                : '';

            userHTML += `
                <div style="margin-top: 20px; padding: 15px; border: 1px solid black; border-radius: 8px; background-color: white">
                    <h3 style="color: black; margin-top:0;">Ваш абонемент: ${planName}</h3>
                    <p><strong>Статус:</strong> <span style="color: black; font-weight: bold;">АКТИВЕН</span></p>
                    <p><strong>Осталось сеансов:</strong> ${sessions}</p>
                    <p><strong>Действует до (МСК):</strong> ${validDate}</p>
                    ${discountInfo}
                    <button id="cancel-sub-btn" class="button logout">
                        Отменить подписку
                    </button>
                </div>
            `;
        } else {
            userHTML += `
                <hr>
                <p>У вас нет активного абонемента.</p>
                <a href="subscription_plans.html" class="button">Купить абонемент</a>
            `;
        }
    } catch (e) {
        console.error("Ошибка загрузки профиля", e);
        userHTML += `<p style="color:red">Не удалось загрузить данные подписки.</p>`;
    }

    userHTML += `<br><a href="log_out.html" class="button logout" style="margin-top:20px;">Выйти</a>`;
    userInfoDiv.innerHTML = userHTML;

    const cancelBtn = document.getElementById('cancel-sub-btn');
    if (cancelBtn) {
        cancelBtn.addEventListener('click', () => cancelSubscription(userId));
    }
}

async function cancelSubscription(userId) {
    if (!confirm('Вы уверены, что хотите отменить подписку?')) return;

    try {
        const response = await fetch(`https://localhost:7123/api/UserSubscriptionsAdvanced/cancel/${userId}`, {
            method: 'POST'
        });

        if (response.ok) {
            alert('Подписка успешно отменена.');
            window.location.reload();
        } else {
            const msg = await response.text();
            alert('Ошибка: ' + msg);
        }
    } catch (error) {
        console.error(error);
        alert('Ошибка соединения.');
    }
}