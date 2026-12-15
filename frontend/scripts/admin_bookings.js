document.addEventListener('DOMContentLoaded', async function () {
    const accessMessage = document.getElementById('access-message');
    const bookingsSection = document.getElementById('bookings-section');
    const bookingsTbody = document.getElementById('bookings-tbody');

    // ===== КОНСТАНТЫ ТАЙМЗОНЫ =====
    // Студия работает по московскому времени (UTC+3, без перехода на летнее время с 2014).
    const MOSCOW_TZ = 'Europe/Moscow';
    const MOSCOW_OFFSET_MS = 3 * 60 * 60 * 1000;
    const PAST_TIME_BUFFER_MS = 2 * 60 * 1000;

    // ===== ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ =====

    /**
     * Форматирует ISO-строку (UTC) для отображения в московском времени.
     * Независимо от таймзоны браузера показывает МСК.
     * Пример: "2026-12-15T12:35:00Z" → "15.12.2026, 15:35:00"
     */
    function formatMoscow(isoString) {
        if (!isoString) return '';
        const d = new Date(isoString);
        if (Number.isNaN(d.getTime())) return '';
        return d.toLocaleString('ru-RU', { timeZone: MOSCOW_TZ });
    }

    /**
     * Возвращает компоненты московского времени для ISO-строки (UTC).
     * Используется для валидаций, чтобы не зависеть от TZ браузера.
     */
    function getMoscowParts(isoString) {
        const d = new Date(isoString);
        const msk = new Date(d.getTime() + MOSCOW_OFFSET_MS);
        return {
            year: msk.getUTCFullYear(),
            month: msk.getUTCMonth() + 1,
            day: msk.getUTCDate(),
            hours: msk.getUTCHours(),
            minutes: msk.getUTCMinutes(),
            dayOfWeek: msk.getUTCDay() // 0 = Sunday
        };
    }

    /**
     * "YYYY-MM-DD HH:MM" (московское, как возвращает showDateTimePicker)
     * → ISO-строка UTC с суффиксом "Z".
     * НЕ зависит от таймзоны браузера.
     */
    function moscowStringToUtcIso(value) {
        const [datePart, timePart] = value.split(' ');
        const [y, m, d] = datePart.split('-').map(Number);
        const [hh, mm] = timePart.split(':').map(Number);
        const utcMs = Date.UTC(y, m - 1, d, hh, mm) - MOSCOW_OFFSET_MS;
        return new Date(utcMs).toISOString();
    }

    /**
     * Проверяет, что интервал в московском времени попадает
     * в режим работы студии и не переходит через полночь.
     * Возвращает { ok: true } или { ok: false, message }.
     */
    function validateStudioWorkingHours(studioStart, studioEnd) {
        // studioStart/studioEnd — компоненты из getMoscowParts() или из строки
        if (studioStart.year !== studioEnd.year ||
            studioStart.month !== studioEnd.month ||
            studioStart.day !== studioEnd.day) {
            return { ok: false, message: 'Бронирование помещения не может переходить через полночь.' };
        }

        const isWeekend = studioStart.dayOfWeek === 0 || studioStart.dayOfWeek === 6;
        const openMin = isWeekend ? 11 * 60 : 10 * 60;
        const closeMin = isWeekend ? 21 * 60 : 22 * 60;
        const dayType = isWeekend ? 'выходного' : 'рабочего';

        const startMin = studioStart.hours * 60 + studioStart.minutes;
        const endMin = studioEnd.hours * 60 + studioEnd.minutes;

        if (startMin < openMin || endMin > closeMin) {
            const openStr = String(Math.floor(openMin / 60)).padStart(2, '0') + ':' + String(openMin % 60).padStart(2, '0');
            const closeStr = String(Math.floor(closeMin / 60)).padStart(2, '0') + ':' + String(closeMin % 60).padStart(2, '0');
            return {
                ok: false,
                message: `Бронирование помещения возможно только в период работы студии: ${openStr} – ${closeStr} (${dayType} дня).`
            };
        }

        return { ok: true };
    }

    /**
     * Преобразует строку "YYYY-MM-DD HH:MM" (московское) в компоненты,
     * пригодные для validateStudioWorkingHours.
     */
    function moscowStringToParts(value) {
        const [datePart, timePart] = value.split(' ');
        const [y, m, d] = datePart.split('-').map(Number);
        const [hh, mm] = timePart.split(':').map(Number);
        // День недели по московской дате — через Date.UTC, не зависит от TZ браузера
        const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
        return { year: y, month: m, day: d, hours: hh, minutes: mm, dayOfWeek: dow };
    }

    // ===== АВТОРИЗАЦИЯ =====
    const isLoggedIn = localStorage.getItem('isLoggedIn') === 'true';
    const userData = JSON.parse(localStorage.getItem('userData') || '{}');
    const userUid = userData.userUid;

    if (!isLoggedIn || !userUid) {
        if (accessMessage) {
            accessMessage.style.display = 'block';
            accessMessage.textContent = 'Для доступа к административной панели необходимо войти в систему.';
        }
        window.location.href = 'log_in.html';
        return;
    }

    try {
        // Проверяем, есть ли пользователь в staff_advanced
        const staffCheckResponse = await fetch(`https://localhost:7123/api/StaffAdvanced/byUser/${userUid}`);
        if (!staffCheckResponse.ok) {
            if (accessMessage) {
                accessMessage.style.display = 'block';
                accessMessage.textContent = 'У вас нет прав для доступа к административной панели.';
            }
            return;
        }

        // Однократно обновляем статусы в БД
        try {
            await fetch(
                `https://localhost:7123/api/BookingsAdvanced/admin/refresh-expired-statuses?staffUserUid=${userUid}`,
                { method: 'POST' }
            );
        } catch (e) {
            console.warn('Не удалось обновить статусы бронирований:', e);
        }

        // Загрузка бронирований
        const bookingsResponse = await fetch(`https://localhost:7123/api/BookingsAdvanced/admin?staffUserUid=${userUid}`);
        if (!bookingsResponse.ok) {
            throw new Error('Не удалось загрузить бронирования.');
        }

        const bookings = await bookingsResponse.json();

        if (!Array.isArray(bookings) || bookings.length === 0) {
            if (accessMessage) {
                accessMessage.style.display = 'block';
                accessMessage.textContent = 'Бронирований пока нет.';
            }
            return;
        }

        if (bookingsSection) {
            bookingsSection.style.display = 'block';
        }

        bookingsTbody.innerHTML = '';

        bookings.forEach(b => {
            const tr = document.createElement('tr');

            const userInfo = b.userEmail
                ? `${b.userName || ''} ${b.userSurname || ''} (${b.userEmail})`
                : b.userUid || '';

            let itemInfo = '';
            if (b.roomId && b.roomName) {
                itemInfo = b.roomName;
            } else if (b.instrumentId && b.instrumentName) {
                itemInfo = b.instrumentName;
            } else if (b.roomId) {
                itemInfo = `Комната #${b.roomId}`;
            } else if (b.instrumentId) {
                itemInfo = `Инструмент #${b.instrumentId}`;
            } else {
                itemInfo = 'Неизвестно';
            }

            const status = String(b.status || '').toLowerCase();
            const canEdit = status !== 'completed' && status !== 'cancelled';

            const shortBookingId = b.bookingUid ? b.bookingUid.substring(0, 4).toUpperCase() : 'N/A';

            const actionsHtml = canEdit
                ? `
                    <button class="admin-cancel-btn" data-id="${b.bookingUid}">Отменить</button>
                    <button class="admin-reschedule-btn" data-id="${b.bookingUid}">Перенести</button>
                `
                : '<span style="color:#777;">Действия недоступны</span>';

            // ОТОБРАЖЕНИЕ: всегда в МСК, независимо от TZ браузера
            tr.innerHTML = `
                <td>${shortBookingId}</td>
                <td>${userInfo}</td>
                <td>${itemInfo}</td>
                <td>${formatMoscow(b.startTime)}</td>
                <td>${formatMoscow(b.endTime)}</td>
                <td>${b.status || ''}</td>
                <td>${b.staffName ? b.staffName : (b.staffUid || '')}</td>
                <td>
                    ${actionsHtml}
                </td>
            `;

            bookingsTbody.appendChild(tr);
        });

        // ===== ОТМЕНА =====
        document.querySelectorAll('.admin-cancel-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const bookingId = btn.getAttribute('data-id');
                if (!confirm('Вы уверены, что хотите отменить это бронирование?')) return;

                try {
                    const resp = await fetch(`https://localhost:7123/api/BookingsAdvanced/${bookingId}/cancel`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ staffUserUid: userUid })
                    });

                    if (!resp.ok) {
                        const msg = await resp.text();
                        throw new Error(msg || 'Ошибка отмены бронирования.');
                    }

                    alert('Бронирование отменено.');
                    window.location.reload();
                } catch (e) {
                    console.error(e);
                    alert('Не удалось отменить бронирование.');
                }
            });
        });

        // ===== ПЕРЕНОС =====
        document.querySelectorAll('.admin-reschedule-btn').forEach(btn => {
            btn.addEventListener('click', async () => {
                const bookingId = btn.getAttribute('data-id');

                const booking = bookings.find(b => b.bookingUid === bookingId);
                if (!booking) {
                    alert('Бронирование не найдено.');
                    return;
                }

                const isInstrument = booking.instrumentId && !booking.roomId;

                let startIso, endIso;
                // Для отображения в confirm-сообщении (что именно ввёл админ)
                let userEnteredStart = '';
                let userEnteredEnd = '';

                if (isInstrument) {
                    // ===== ИНСТРУМЕНТ: только дата, время берём из оригинала =====
                    const newStartDate = await showDatePicker('Выберите новую дату начала');
                    if (!newStartDate) return;
                    const newEndDate = await showDatePicker('Выберите новую дату окончания');
                    if (!newEndDate) return;

                    // Время оригинала — в МОСКОВСКОЙ таймзоне (не в TZ браузера!)
                    const sParts = getMoscowParts(booking.startTime);
                    const eParts = getMoscowParts(booking.endTime);

                    const startHour = String(sParts.hours).padStart(2, '0');
                    const startMinute = String(sParts.minutes).padStart(2, '0');
                    const endHour = String(eParts.hours).padStart(2, '0');
                    const endMinute = String(eParts.minutes).padStart(2, '0');

                    // Явный offset +03:00 — корректно парсится в любой TZ браузера
                    startIso = `${newStartDate}T${startHour}:${startMinute}:00+03:00`;
                    endIso = `${newEndDate}T${endHour}:${endMinute}:00+03:00`;

                    userEnteredStart = `${newStartDate} ${startHour}:${startMinute}`;
                    userEnteredEnd = `${newEndDate} ${endHour}:${endMinute}`;
                } else {
                    // ===== ПОМЕЩЕНИЕ: дата + время =====
                    const newStartStr = await showDateTimePicker('Выберите новое время начала');
                    if (!newStartStr) return;
                    const newEndStr = await showDateTimePicker('Выберите новое время окончания');
                    if (!newEndStr) return;

                    userEnteredStart = newStartStr;
                    userEnteredEnd = newEndStr;

                    // ---- ПРОВЕРКИ НА МОСКОВСКИХ КОМПОНЕНТАХ (до конвертации в UTC) ----
                    const startParts = moscowStringToParts(newStartStr);
                    const endParts = moscowStringToParts(newEndStr);

                    // 1) Нельзя переходить через полночь
                    if (startParts.year !== endParts.year ||
                        startParts.month !== endParts.month ||
                        startParts.day !== endParts.day) {
                        alert('Бронирование помещения не может переходить через полночь.');
                        return;
                    }

                    // 2) Режим работы студии
                    const workingCheck = validateStudioWorkingHours(startParts, endParts);
                    if (!workingCheck.ok) {
                        alert(workingCheck.message);
                        return;
                    }

                    // 3) Начало < конец (по московским минутам)
                    const startMin = startParts.hours * 60 + startParts.minutes;
                    const endMin = endParts.hours * 60 + endParts.minutes;
                    if (startMin >= endMin) {
                        alert('Время начала должно быть строго раньше времени окончания.');
                        return;
                    }

                    // 4) Только теперь конвертируем в UTC
                    startIso = moscowStringToUtcIso(newStartStr);
                    endIso = moscowStringToUtcIso(newEndStr);
                }

                // ===== ОБЩИЕ ПРОВЕРКИ (на UTC-ISO) =====
                const startDate = new Date(startIso);
                const endDate = new Date(endIso);

                if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
                    alert('Неверный формат даты/времени. Проверьте ввод.');
                    return;
                }

                if (startDate >= endDate) {
                    alert('Время начала должно быть строго раньше времени окончания.');
                    return;
                }

                // Новое время не может быть в прошлом
                if (startDate.getTime() < Date.now() - PAST_TIME_BUFFER_MS) {
                    alert('Нельзя перенести бронирование в прошедшее время.');
                    return;
                }

                // Длительность должна совпадать с оригинальной
                const newDuration = endDate.getTime() - startDate.getTime();
                const originalStart = new Date(booking.startTime);
                const originalEnd = new Date(booking.endTime);
                const originalDuration = originalEnd.getTime() - originalStart.getTime();

                if (Math.abs(newDuration - originalDuration) > 1000) {
                    const origHours = Math.floor(originalDuration / 3600000);
                    const origDays = Math.floor(originalDuration / 86400000);
                    const durationText = isInstrument ? `${origDays} дн.` : `${origHours} ч.`;
                    alert(`Длительность бронирования должна остаться прежней: ${durationText}.`);
                    return;
                }

                // Дополнительная проверка режима работы — уже на UTC-ISO,
                // через getMoscowParts (вторая линия защиты)
                if (!isInstrument) {
                    const sParts = getMoscowParts(startIso);
                    const eParts = getMoscowParts(endIso);
                    const v = validateStudioWorkingHours(sParts, eParts);
                    if (!v.ok) {
                        alert(v.message);
                        return;
                    }
                }

                // ===== ПОДТВЕРЖДЕНИЕ: показываем админу, что именно будет сохранено =====
                const confirmMsg =
                    `Перенести бронирование?\n\n` +
                    `Было: ${formatMoscow(booking.startTime)} – ${formatMoscow(booking.endTime)}\n` +
                    `Станет (МСК): ${formatMoscow(startIso)} – ${formatMoscow(endIso)}\n\n` +
                    `Вы ввели: ${userEnteredStart} – ${userEnteredEnd}`;
                if (!confirm(confirmMsg)) return;

                try {
                    const resp = await fetch(`https://localhost:7123/api/BookingsAdvanced/${bookingId}/reschedule`, {
                        method: 'PUT',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                            staffUserUid: userUid,
                            startTime: startIso,
                            endTime: endIso
                        })
                    });

                    if (!resp.ok) {
                        const msg = await resp.text();
                        throw new Error(msg || 'Ошибка переноса бронирования.');
                    }

                    alert('Бронирование успешно перенесено.');
                    window.location.reload();
                } catch (e) {
                    console.error(e);
                    alert('Не удалось перенести бронирование.');
                }
            });
        });

    } catch (error) {
        console.error('Ошибка загрузки админской панели бронирований:', error);
        if (accessMessage) {
            accessMessage.style.display = 'block';
            accessMessage.textContent = 'Произошла ошибка при загрузке панели бронирований.';
        }
    }
});