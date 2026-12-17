using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading.Tasks;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using WebAPI;
using WebAPI.Models;

namespace WebAPI.Controllers
{
    [Route("api/[controller]")]
    [ApiController]
    public class BookingsAdvancedController : ControllerBase
    {
        private readonly PracticeProjectContext _context;

        public BookingsAdvancedController(PracticeProjectContext context)
        {
            _context = context;
        }

        // Строит UTC-границы московских суток: [date 00:00 МСК, date+1 00:00 МСК).
        // date — DateTime с Kind = Unspecified (как приходит из query string).
        private static (DateTime startUtc, DateTime endUtc) GetMoscowDayBoundsUtc(DateTime moscowDate)
        {
            // Берём дату (без времени), считаем её московской полуночью,
            // переводим в UTC через таймзону студии.
            var localDate = DateTime.SpecifyKind(moscowDate.Date, DateTimeKind.Unspecified);
            var startLocal = TimeZoneInfo.ConvertTimeToUtc(localDate, StudioTimeZone);
            var endLocal = TimeZoneInfo.ConvertTimeToUtc(localDate.AddDays(1), StudioTimeZone);
            return (DateTime.SpecifyKind(startLocal, DateTimeKind.Utc),
                    DateTime.SpecifyKind(endLocal, DateTimeKind.Utc));
        }

        // Строит UTC-границы московского интервала [date + startTime, date + endTime).
        // Возвращает false, если формат времени некорректен или startTime >= endTime.
        private static bool TryGetMoscowIntervalUtc(
            DateTime moscowDate,
            string startTime,
            string endTime,
            out DateTime startUtc,
            out DateTime endUtc,
            out string errorMessage)
        {
            startUtc = default;
            endUtc = default;
            errorMessage = string.Empty;

            if (!TimeSpan.TryParse(startTime, out var startSlot) ||
                !TimeSpan.TryParse(endTime, out var endSlot))
            {
                errorMessage = "Некорректный формат времени. Ожидается формат ЧЧ:ММ (например, 10:00).";
                return false;
            }

            if (startSlot < TimeSpan.Zero || startSlot >= TimeSpan.FromDays(1) ||
                endSlot <= TimeSpan.Zero || endSlot > TimeSpan.FromDays(1))
            {
                errorMessage = "Время должно находиться в пределах одних суток (00:00 – 24:00).";
                return false;
            }

            if (startSlot >= endSlot)
            {
                errorMessage = "Время начала должно быть строго раньше времени окончания.";
                return false;
            }

            var localDate = DateTime.SpecifyKind(moscowDate.Date, DateTimeKind.Unspecified);
            var startLocal = localDate + startSlot;
            var endLocal = localDate + endSlot;

            var convertedStart = TimeZoneInfo.ConvertTimeToUtc(startLocal, StudioTimeZone);
            var convertedEnd = TimeZoneInfo.ConvertTimeToUtc(endLocal, StudioTimeZone);

            startUtc = DateTime.SpecifyKind(convertedStart, DateTimeKind.Utc);
            endUtc = DateTime.SpecifyKind(convertedEnd, DateTimeKind.Utc);
            return true;
        }

        // ===== ТАЙМЗОНА СТУДИИ (МОСКВА, UTC+3) =====
        private static readonly TimeZoneInfo StudioTimeZone = ResolveStudioTimeZone();

        private static TimeZoneInfo ResolveStudioTimeZone()
        {
            if (TimeZoneInfo.TryFindSystemTimeZoneById("Europe/Moscow", out var iana))
                return iana;

            try { return TimeZoneInfo.FindSystemTimeZoneById("Russian Standard Time"); }
            catch { /* fallthrough */ }

            return TimeZoneInfo.CreateCustomTimeZone(
                "MSK+3", TimeSpan.FromHours(3), "Moscow Standard Time", "Moscow Standard Time");
        }

        // В БД время хранится в UTC, поэтому все сравнения "сейчас" — через UtcNow.
        private static DateTime StudioNowUtc() => DateTime.UtcNow;

        private static readonly TimeSpan PastTimeGracePeriod = TimeSpan.FromMinutes(2);

        // Приводит любое входящее DateTime к UTC (Kind = Utc).
        private static DateTime NormalizeToUtc(DateTime value)
        {
            switch (value.Kind)
            {
                case DateTimeKind.Utc:
                    return value;
                case DateTimeKind.Local:
                    return value.ToUniversalTime();
                default: // Unspecified — считаем UTC
                    return DateTime.SpecifyKind(value, DateTimeKind.Utc);
            }
        }

        // UTC → московское время (для отображения и валидации режима работы).
        private static DateTime UtcToStudio(DateTime utc)
        {
            var normalized = NormalizeToUtc(utc);
            return TimeZoneInfo.ConvertTimeFromUtc(normalized, StudioTimeZone);
        }

        // Проверяет, что интервал [start, end) в московском времени
        // попадает в режим работы студии и не переходит через полночь.
        private static bool IsWithinStudioWorkingHours(DateTime studioStart, DateTime studioEnd)
        {
            if (studioStart.Date != studioEnd.Date)
                return false;

            var isWeekend = studioStart.DayOfWeek == DayOfWeek.Saturday
                         || studioStart.DayOfWeek == DayOfWeek.Sunday;

            var studioOpen  = isWeekend ? new TimeSpan(11, 0, 0) : new TimeSpan(10, 0, 0);
            var studioClose = isWeekend ? new TimeSpan(21, 0, 0) : new TimeSpan(22, 0, 0);

            return studioStart.TimeOfDay >= studioOpen && studioEnd.TimeOfDay <= studioClose;
        }

        private static string FormatWorkingHoursError(DateTime studioStart)
        {
            var isWeekend = studioStart.DayOfWeek == DayOfWeek.Saturday
                         || studioStart.DayOfWeek == DayOfWeek.Sunday;
            var dayType = isWeekend ? "выходного" : "рабочего";
            var openStr  = isWeekend ? "11:00" : "10:00";
            var closeStr = isWeekend ? "21:00" : "22:00";
            return $"Бронирование помещения возможно только в период работы студии: {openStr} – {closeStr} ({dayType} дни).";
        }

        private async Task<int> RefreshBookingStatusesByEndTimeAsync()
        {
            // В БД время хранится в UTC, поэтому сравниваем с DateTime.UtcNow.
            var now = StudioNowUtc();

            var bookings = await _context.BookingsAdvanceds
                .Where(b =>
                    b.Status != "cancelled" &&
                    b.EndTime.HasValue)
                .ToListAsync();

            int updatedCount = 0;
            foreach (var booking in bookings)
            {
                var shouldStatus = booking.EndTime!.Value < now ? "completed" : "in progress";
                if (!string.Equals(booking.Status, shouldStatus, StringComparison.Ordinal))
                {
                    booking.Status = shouldStatus;
                    updatedCount++;
                }
            }

            if (updatedCount > 0)
            {
                await _context.SaveChangesAsync();
            }

            return updatedCount;
        }

        private async Task<bool> HasConflictAsync(Guid bookingUidToIgnore, int? roomId, int? instrumentId, DateTime startTimeUtc, DateTime endTimeUtc)
        {
            var baseQuery = _context.BookingsAdvanceds
                .Where(b =>
                    b.BookingUid != bookingUidToIgnore &&
                    b.Status != "cancelled" &&
                    b.StartTime.HasValue &&
                    b.EndTime.HasValue);

            if (roomId.HasValue)
                baseQuery = baseQuery.Where(b => b.RoomId == roomId.Value);

            if (instrumentId.HasValue)
                baseQuery = baseQuery.Where(b => b.InstrumentId == instrumentId.Value);

            // Пересечение [startTime, endTime) и [b.StartTime, b.EndTime)
            return await baseQuery.AnyAsync(b =>
                startTimeUtc < b.EndTime!.Value &&
                endTimeUtc > b.StartTime!.Value);
        }

        // GET: api/BookingsAdvanced
        [HttpGet]
        public async Task<ActionResult<IEnumerable<BookingsAdvanced>>> GetBookingsAdvanceds()
        {
            await RefreshBookingStatusesByEndTimeAsync();
            return await _context.BookingsAdvanceds.ToListAsync();
        }

        // GET: api/BookingsAdvanced/admin?staffUserUid={userUid}
        [HttpGet("admin")]
        public async Task<ActionResult<IEnumerable<object>>> GetBookingsForAdmin([FromQuery] Guid staffUserUid)
        {
            await RefreshBookingStatusesByEndTimeAsync();

            var isStaff = await _context.StaffAdvanceds
                .AnyAsync(s => s.UserUid == staffUserUid);

            if (!isStaff)
                return Forbid();

            var bookings = await _context.BookingsAdvanceds
                .Include(b => b.UserU)
                .Include(b => b.Room)
                .Include(b => b.Instrument)
                .Include(b => b.StaffU)
                .Select(b => new
                {
                    b.BookingUid,
                    b.UserUid,
                    userName = b.UserU != null ? b.UserU.Name : null,
                    userSurname = b.UserU != null ? b.UserU.Surname : null,
                    userEmail = b.UserU != null ? b.UserU.Email : null,
                    b.RoomId,
                    roomName = b.Room != null ? b.Room.Name : null,
                    b.InstrumentId,
                    instrumentName = b.Instrument != null ? b.Instrument.Name : null,
                    b.StaffUid,
                    staffName = b.StaffU != null ? b.StaffU.StaffPosition : null,
                    b.StartTime,
                    b.EndTime,
                    b.Status
                })
                .ToListAsync();

            return bookings;
        }

        // GET: api/BookingsAdvanced/byRoom/{roomId}
        [HttpGet("byRoom/{roomId}")]
        public async Task<ActionResult<IEnumerable<object>>> GetBookingsByRoom([FromRoute] int roomId)
        {
            var bookings = await _context.BookingsAdvanceds
                .Where(b =>
                    b.RoomId == roomId &&
                    b.Status != "cancelled" &&
                    b.StartTime.HasValue &&
                    b.EndTime.HasValue)
                .Select(b => new
                {
                    b.BookingUid,
                    b.StartTime,
                    b.EndTime,
                    b.Status
                })
                .ToListAsync();

            return bookings;
        }

        // GET: api/BookingsAdvanced/byInstrument/{instrumentId}
        [HttpGet("byInstrument/{instrumentId}")]
        public async Task<ActionResult<IEnumerable<object>>> GetBookingsByInstrument([FromRoute] int instrumentId)
        {
            var bookings = await _context.BookingsAdvanceds
                .Where(b =>
                    b.InstrumentId == instrumentId &&
                    b.Status != "cancelled" &&
                    b.StartTime.HasValue &&
                    b.EndTime.HasValue)
                .Select(b => new
                {
                    b.BookingUid,
                    b.StartTime,
                    b.EndTime,
                    b.Status
                })
                .ToListAsync();

            return bookings;
        }

        // GET: api/BookingsAdvanced/5
        [HttpGet("{id}")]
        public async Task<ActionResult<BookingsAdvanced>> GetBookingsAdvanced(Guid id)
        {
            await RefreshBookingStatusesByEndTimeAsync();
            var bookingsAdvanced = await _context.BookingsAdvanceds.FindAsync(id);

            if (bookingsAdvanced == null)
                return NotFound();

            return bookingsAdvanced;
        }

        // GET: api/BookingsAdvanced/available-ids?date=2024-01-15&type=instrument
        [HttpGet("available-ids")]
        public async Task<ActionResult<object>> GetAvailableItemIds(
            [FromQuery] DateTime date,
            [FromQuery] string type)
        {
            // date — московская дата (как её выбрал пользователь).
            // Строим UTC-границы московских суток: [date 00:00 МСК, date+1 00:00 МСК).
            var (startOfDayUtc, endOfDayUtc) = GetMoscowDayBoundsUtc(date);

            if (type == "instrument")
            {
                var allInstruments = await _context.Equipment
                    .Where(e => e.IsRentable == true)
                    .Select(e => e.EquipmentId)
                    .ToListAsync();

                var busyInstrumentIds = await _context.BookingsAdvanceds
                    .Where(b => b.InstrumentId.HasValue &&
                                b.Status != "cancelled" &&
                                b.StartTime < endOfDayUtc &&
                                b.EndTime > startOfDayUtc)
                    .Select(b => b.InstrumentId.Value)
                    .Distinct()
                    .ToListAsync();

                var availableIds = allInstruments.Except(busyInstrumentIds).ToList();
                return Ok(new { date, type, availableIds });
            }
            else if (type == "room")
            {
                var allRooms = await _context.Rooms
                    .Select(r => r.RoomId)
                    .ToListAsync();

                var busyRoomIds = await _context.BookingsAdvanceds
                    .Where(b => b.RoomId.HasValue &&
                                b.Status != "cancelled" &&
                                b.StartTime < endOfDayUtc &&
                                b.EndTime > startOfDayUtc)
                    .Select(b => b.RoomId.Value)
                    .Distinct()
                    .ToListAsync();

                var availableIds = allRooms.Except(busyRoomIds).ToList();
                return Ok(new { date, type, availableIds });
            }

            return BadRequest("Type must be 'instrument' or 'room'");
        }

        // GET: api/BookingsAdvanced/available-room-slots?date=2024-04-28&startTime=10:00&endTime=12:00
        [HttpGet("available-room-slots")]
        public async Task<ActionResult<object>> GetAvailableRoomSlots(
            [FromQuery] DateTime date,
            [FromQuery] string startTime,
            [FromQuery] string endTime)
        {
            if (string.IsNullOrWhiteSpace(startTime) || string.IsNullOrWhiteSpace(endTime))
                return BadRequest("Необходимо указать startTime и endTime.");

            if (!TryGetMoscowIntervalUtc(
                    date, startTime, endTime,
                    out var requestedStartUtc, out var requestedEndUtc, out var errorMessage))
            {
                return BadRequest(errorMessage);
            }

            // Проверка рабочих часов студии (будни 10:00–22:00, выходные 11:00–21:00 МСК)
            var studioStart = UtcToStudio(requestedStartUtc);
            var studioEnd = UtcToStudio(requestedEndUtc);
            if (!IsWithinStudioWorkingHours(studioStart, studioEnd))
            {
                return BadRequest(FormatWorkingHoursError(studioStart));
            }

            var allRooms = await _context.Rooms
                .Select(r => new { r.RoomId, r.Name, r.RoomTypeId })
                .ToListAsync();
                if (string.IsNullOrWhiteSpace(startTime) || string.IsNullOrWhiteSpace(endTime))
                    return BadRequest("Необходимо указать startTime и endTime.");

            var busyRoomIds = await _context.BookingsAdvanceds
                .Where(b => b.RoomId.HasValue &&
                            b.Status != "cancelled" &&
                            b.StartTime < requestedEndUtc &&
                            b.EndTime > requestedStartUtc)
                .Select(b => b.RoomId.Value)
                .Distinct()
                .ToListAsync();

            var availableRooms = allRooms
                .Where(r => !busyRoomIds.Contains(r.RoomId))
                .Select(r => new { r.RoomId, r.Name, r.RoomTypeId })
                .ToList();

            return Ok(new
            {
                date,
                startTime,
                endTime,
                availableRoomIds = availableRooms.Select(r => r.RoomId).ToList(),
                availableRooms
            });
        }

        // GET: api/BookingsAdvanced/userHistory/{userUid}
        [HttpGet("userHistory/{userUid}")]
        public async Task<ActionResult<IEnumerable<object>>> GetUserBookingsHistory(Guid userUid)
        {
            await RefreshBookingStatusesByEndTimeAsync();

            var bookings = await _context.BookingsAdvanceds
                .Where(b => b.UserUid == userUid)
                .Select(b => new
                {
                    b.BookingUid,
                    b.UserUid,
                    b.RoomId,
                    b.InstrumentId,

                    ExtraEquipmentIds = _context.BookingEquipments
                        .Where(be => be.BookingUid == b.BookingUid)
                        .Select(be => be.EquipmentId)
                        .Distinct()
                        .ToList(),

                    b.StartTime,
                    b.EndTime,
                    b.Status,
                    b.CreationDate,
                    TotalSum = _context.BillsAdvanceds
                        .Where(bill => bill.BookingUid == b.BookingUid)
                        .Select(bill => bill.TotalSum)
                        .FirstOrDefault(),
                    SubscriptionUsed = _context.BillsAdvanceds
                        .Where(bill => bill.BookingUid == b.BookingUid)
                        .Select(bill => bill.SubscriptionUsed)
                        .FirstOrDefault()
                })
                .ToListAsync();

            return Ok(bookings);
        }

        // PUT: api/BookingsAdvanced/5
        [HttpPut("{id}")]
        public async Task<IActionResult> PutBookingsAdvanced(Guid id, BookingsAdvanced bookingsAdvanced)
        {
            if (id != bookingsAdvanced.BookingUid)
                return BadRequest();

            if (bookingsAdvanced.StartTime.HasValue && bookingsAdvanced.EndTime.HasValue
                && bookingsAdvanced.StartTime.Value >= bookingsAdvanced.EndTime.Value)
            {
                return BadRequest("Время начала должно быть строго раньше времени окончания.");
            }

            // Нормализация в UTC
            if (bookingsAdvanced.StartTime.HasValue)
                bookingsAdvanced.StartTime = NormalizeToUtc(bookingsAdvanced.StartTime.Value);
            if (bookingsAdvanced.EndTime.HasValue)
                bookingsAdvanced.EndTime = NormalizeToUtc(bookingsAdvanced.EndTime.Value);

            // Валидация режима работы для помещений
            if (bookingsAdvanced.RoomId.HasValue
                && bookingsAdvanced.StartTime.HasValue
                && bookingsAdvanced.EndTime.HasValue)
            {
                var studioStart = UtcToStudio(bookingsAdvanced.StartTime.Value);
                var studioEnd = UtcToStudio(bookingsAdvanced.EndTime.Value);
                if (!IsWithinStudioWorkingHours(studioStart, studioEnd))
                    return BadRequest(FormatWorkingHoursError(studioStart));
            }

            // Проверка конфликтов
            if (bookingsAdvanced.StartTime.HasValue && bookingsAdvanced.EndTime.HasValue
                && (bookingsAdvanced.RoomId.HasValue || bookingsAdvanced.InstrumentId.HasValue))
            {
                var conflicts = await HasConflictAsync(
                    bookingUidToIgnore: bookingsAdvanced.BookingUid,
                    roomId: bookingsAdvanced.RoomId,
                    instrumentId: bookingsAdvanced.InstrumentId,
                    startTimeUtc: bookingsAdvanced.StartTime.Value,
                    endTimeUtc: bookingsAdvanced.EndTime.Value);

                if (conflicts)
                {
                    if (bookingsAdvanced.RoomId.HasValue)
                        return Conflict("Помещение уже занято на выбранное время.");
                    return Conflict("Инструмент уже занят на выбранное время.");
                }
            }

            if (bookingsAdvanced.EndTime.HasValue)
            {
                bookingsAdvanced.Status = bookingsAdvanced.EndTime.Value >= StudioNowUtc()
                    ? "in progress"
                    : "completed";
            }

            _context.Entry(bookingsAdvanced).State = EntityState.Modified;

            try
            {
                await _context.SaveChangesAsync();
            }
            catch (DbUpdateConcurrencyException)
            {
                if (!BookingsAdvancedExists(id))
                    return NotFound();
                throw;
            }

            return NoContent();
        }

        public class AdminBookingUpdateRequest
        {
            public Guid StaffUserUid { get; set; }
            public DateTime? StartTime { get; set; }
            public DateTime? EndTime { get; set; }
        }

        // PUT: api/BookingsAdvanced/{id}/cancel
        [HttpPut("{id}/cancel")]
        public async Task<IActionResult> CancelBooking(Guid id, [FromBody] AdminBookingUpdateRequest request)
        {
            var isStaff = await _context.StaffAdvanceds
                .AnyAsync(s => s.UserUid == request.StaffUserUid);

            if (!isStaff)
                return Forbid();

            var booking = await _context.BookingsAdvanceds.FindAsync(id);
            if (booking == null)
                return NotFound();

            var roomName = "";
            var instrumentName = "";
            if (booking.RoomId.HasValue)
            {
                var room = await _context.Rooms.FindAsync(booking.RoomId);
                roomName = room?.Name ?? "Помещение";
            }
            else if (booking.InstrumentId.HasValue)
            {
                var instrument = await _context.Equipment.FindAsync(booking.InstrumentId);
                instrumentName = instrument?.Name ?? "Инструмент";
            }

            var itemType = booking.RoomId.HasValue ? "помещения" : "инструмента";
            var itemName = string.IsNullOrWhiteSpace(roomName) ? instrumentName : roomName;

            var startTimeStr = booking.StartTime.HasValue
                ? UtcToStudio(booking.StartTime.Value).ToString("dd.MM.yyyy HH:mm")
                : "";
            var endTimeStr = booking.EndTime.HasValue
                ? UtcToStudio(booking.EndTime.Value).ToString("dd.MM.yyyy HH:mm")
                : "";

            booking.Status = "cancelled";
            await _context.SaveChangesAsync();

            // === ВОЗВРАТ СЕАНСА АБОНЕМЕНТА ===
            var bill = await _context.BillsAdvanceds
                .FirstOrDefaultAsync(b => b.BookingUid == booking.BookingUid);

            if (bill != null && bill.SubscriptionUsed == true && bill.SubscriptionUid.HasValue)
            {
                var subscription = await _context.UserSubscriptionsAdvanceds
                    .FirstOrDefaultAsync(s => s.SubscriptionUid == bill.SubscriptionUid);

                if (subscription != null)
                {
                    subscription.SessionsRemaining = (subscription.SessionsRemaining ?? 0) + 1;
                    subscription.IsActive = true;
                    await _context.SaveChangesAsync();
                }
            }

            // === УВЕДОМЛЕНИЕ ===
            if (booking.UserUid.HasValue)
            {
                try
                {
                    var cancellationNotification = new Notification
                    {
                        UserUid = booking.UserUid.Value,
                        BookingUid = booking.BookingUid,
                        NotificationType = "booking_cancelled",
                        Title = "Бронирование отменено",
                        Message = $"Ваше бронирование {itemType} \"{itemName}\" на {startTimeStr} – {endTimeStr} было отменено администратором.",
                        CreatedAt = StudioNowUtc(),
                        IsRead = false
                    };

                    _context.Notifications.Add(cancellationNotification);
                    await _context.SaveChangesAsync();
                }
                catch (Exception)
                {
                    // Отмена уже сохранена; ошибка уведомления не должна ломать ответ.
                }
            }

            return NoContent();
        }

        public class UserBookingCancelRequest
        {
            public Guid UserUid { get; set; }
        }

        // PUT: api/BookingsAdvanced/{id}/user-cancel
        [HttpPut("{id}/user-cancel")]
        public async Task<IActionResult> CancelBookingByUser(Guid id, [FromBody] UserBookingCancelRequest request)
        {
            if (request == null || request.UserUid == Guid.Empty)
                return BadRequest("Не указан идентификатор пользователя.");

            var booking = await _context.BookingsAdvanceds.FindAsync(id);
            if (booking == null)
                return NotFound("Бронирование не найдено.");

            if (!booking.UserUid.HasValue || booking.UserUid.Value != request.UserUid)
                return Forbid();

            if (string.Equals(booking.Status, "cancelled", StringComparison.OrdinalIgnoreCase))
                return BadRequest("Бронирование уже отменено.");

            if (string.Equals(booking.Status, "completed", StringComparison.OrdinalIgnoreCase))
                return BadRequest("Нельзя отменить завершённое бронирование.");

            var roomName = "";
            var instrumentName = "";
            if (booking.RoomId.HasValue)
            {
                var room = await _context.Rooms.FindAsync(booking.RoomId);
                roomName = room?.Name ?? "Помещение";
            }
            else if (booking.InstrumentId.HasValue)
            {
                var instrument = await _context.Equipment.FindAsync(booking.InstrumentId);
                instrumentName = instrument?.Name ?? "Инструмент";
            }

            var itemType = booking.RoomId.HasValue ? "помещения" : "инструмента";
            var itemName = string.IsNullOrWhiteSpace(roomName) ? instrumentName : roomName;

            var startTimeStr = booking.StartTime.HasValue
                ? UtcToStudio(booking.StartTime.Value).ToString("dd.MM.yyyy HH:mm")
                : "";
            var endTimeStr = booking.EndTime.HasValue
                ? UtcToStudio(booking.EndTime.Value).ToString("dd.MM.yyyy HH:mm")
                : "";

            booking.Status = "cancelled";
            await _context.SaveChangesAsync();

            // === ВОЗВРАТ СЕАНСА АБОНЕМЕНТА ===
            var bill = await _context.BillsAdvanceds
                .FirstOrDefaultAsync(b => b.BookingUid == booking.BookingUid);

            if (bill != null && bill.SubscriptionUsed == true && bill.SubscriptionUid.HasValue)
            {
                var subscription = await _context.UserSubscriptionsAdvanceds
                    .FirstOrDefaultAsync(s => s.SubscriptionUid == bill.SubscriptionUid);

                if (subscription != null)
                {
                    subscription.SessionsRemaining = (subscription.SessionsRemaining ?? 0) + 1;
                    subscription.IsActive = true;
                    await _context.SaveChangesAsync();
                }
            }

            // === УВЕДОМЛЕНИЕ ===
            try
            {
                var cancellationNotification = new Notification
                {
                    UserUid = booking.UserUid.Value,
                    BookingUid = booking.BookingUid,
                    NotificationType = "booking_cancelled",
                    Title = "Бронирование отменено",
                    Message = $"Вы отменили бронирование {itemType} \"{itemName}\" на {startTimeStr} – {endTimeStr}.",
                    CreatedAt = StudioNowUtc(),
                    IsRead = false
                };

                _context.Notifications.Add(cancellationNotification);
                await _context.SaveChangesAsync();
            }
            catch (Exception)
            {
                // Отмена уже сохранена; ошибка уведомления не должна ломать ответ.
            }

            return NoContent();
        }

        // PUT: api/BookingsAdvanced/{id}/reschedule
        [HttpPut("{id}/reschedule")]
        public async Task<IActionResult> RescheduleBooking(Guid id, [FromBody] AdminBookingUpdateRequest request)
        {
            var isStaff = await _context.StaffAdvanceds
                .AnyAsync(s => s.UserUid == request.StaffUserUid);

            if (!isStaff)
                return Forbid();

            var booking = await _context.BookingsAdvanceds.FindAsync(id);
            if (booking == null)
                return NotFound();

            if (!booking.StartTime.HasValue || !booking.EndTime.HasValue)
                return BadRequest("У бронирования не заданы StartTime/EndTime.");

            var oldStartTimeUtc = booking.StartTime.Value;
            var oldEndTimeUtc = booking.EndTime.Value;
            var originalDuration = oldEndTimeUtc - oldStartTimeUtc;

            DateTime newStartUtc;
            DateTime newEndUtc;

            if (request.StartTime.HasValue && request.EndTime.HasValue)
            {
                var requestedStartUtc = NormalizeToUtc(request.StartTime.Value);
                var requestedEndUtc = NormalizeToUtc(request.EndTime.Value);
                var requestedDuration = requestedEndUtc - requestedStartUtc;

                if (Math.Abs((requestedDuration - originalDuration).TotalSeconds) > 1)
                    return BadRequest("Длительность бронирования не должна изменяться при переносе.");

                newStartUtc = requestedStartUtc;
                newEndUtc = requestedEndUtc;
            }
            else if (request.StartTime.HasValue)
            {
                newStartUtc = NormalizeToUtc(request.StartTime.Value);
                newEndUtc = newStartUtc + originalDuration;
            }
            else if (request.EndTime.HasValue)
            {
                newEndUtc = NormalizeToUtc(request.EndTime.Value);
                newStartUtc = newEndUtc - originalDuration;
            }
            else
            {
                return BadRequest("Укажите новое время начала или окончания бронирования.");
            }

            if (newStartUtc >= newEndUtc)
                return BadRequest("Время начала должно быть строго раньше времени окончания.");

            if (newStartUtc < StudioNowUtc() - PastTimeGracePeriod)
                return BadRequest("Нельзя перенести бронирование в прошедшее время.");

            // Валидация режима работы для помещений
            if (booking.RoomId.HasValue)
            {
                var studioStart = UtcToStudio(newStartUtc);
                var studioEnd = UtcToStudio(newEndUtc);

                if (!IsWithinStudioWorkingHours(studioStart, studioEnd))
                    return BadRequest(FormatWorkingHoursError(studioStart));
            }

            // Проверка конфликтов
            if (booking.RoomId.HasValue || booking.InstrumentId.HasValue)
            {
                var conflicts = await HasConflictAsync(
                    bookingUidToIgnore: booking.BookingUid,
                    roomId: booking.RoomId,
                    instrumentId: booking.InstrumentId,
                    startTimeUtc: newStartUtc,
                    endTimeUtc: newEndUtc);

                if (conflicts)
                {
                    if (booking.RoomId.HasValue)
                        return Conflict("Помещение уже занято на выбранное время.");
                    return Conflict("Инструмент уже занят на выбранное время.");
                }
            }

            booking.StartTime = newStartUtc;
            booking.EndTime = newEndUtc;
            booking.Status = newEndUtc >= StudioNowUtc() ? "in progress" : "completed";

            await _context.SaveChangesAsync();

            // === УВЕДОМЛЕНИЕ (в московском времени) ===
            if (booking.UserUid.HasValue)
            {
                try
                {
                    var roomName = "";
                    var instrumentName = "";
                    if (booking.RoomId.HasValue)
                    {
                        var room = await _context.Rooms.FindAsync(booking.RoomId);
                        roomName = room?.Name ?? "Помещение";
                    }
                    else if (booking.InstrumentId.HasValue)
                    {
                        var instrument = await _context.Equipment.FindAsync(booking.InstrumentId);
                        instrumentName = instrument?.Name ?? "Инструмент";
                    }

                    var itemType = booking.RoomId.HasValue ? "помещения" : "инструмента";
                    var itemName = string.IsNullOrWhiteSpace(roomName) ? instrumentName : roomName;

                    var oldStartStr = UtcToStudio(oldStartTimeUtc).ToString("dd.MM.yyyy HH:mm");
                    var oldEndStr = UtcToStudio(oldEndTimeUtc).ToString("dd.MM.yyyy HH:mm");
                    var newStartStr = UtcToStudio(newStartUtc).ToString("dd.MM.yyyy HH:mm");
                    var newEndStr = UtcToStudio(newEndUtc).ToString("dd.MM.yyyy HH:mm");

                    var rescheduleNotification = new Notification
                    {
                        UserUid = booking.UserUid.Value,
                        BookingUid = booking.BookingUid,
                        NotificationType = "booking_rescheduled",
                        Title = "Бронирование перенесено",
                        Message = $"Ваше бронирование {itemType} \"{itemName}\" перенесено с {oldStartStr} – {oldEndStr} на {newStartStr} – {newEndStr}.",
                        CreatedAt = StudioNowUtc(),
                        IsRead = false
                    };

                    _context.Notifications.Add(rescheduleNotification);
                    await _context.SaveChangesAsync();
                }
                catch (Exception)
                {
                    // Перенос уже сохранён; ошибка уведомления не должна ломать ответ.
                }
            }

            return NoContent();
        }

        public class CreateBookingRequest
        {
            public Guid UserUid { get; set; }
            public int? RoomId { get; set; }
            public int? InstrumentId { get; set; }
            public DateTime StartTime { get; set; }
            public DateTime EndTime { get; set; }
            public List<int> SelectedEquipment { get; set; } = new List<int>();
        }

        // POST: api/BookingsAdvanced
        [HttpPost]
        public async Task<ActionResult<object>> PostBookingsAdvanced([FromBody] CreateBookingRequest request)
        {
            // Приводим входные данные к UTC
            var startUtc = NormalizeToUtc(request.StartTime);
            var endUtc = NormalizeToUtc(request.EndTime);
            var nowUtc = StudioNowUtc();

            var booking = new BookingsAdvanced
            {
                BookingUid = Guid.NewGuid(),
                UserUid = request.UserUid,
                RoomId = request.RoomId,
                InstrumentId = request.InstrumentId,
                StartTime = startUtc,
                EndTime = endUtc,
                CreationDate = nowUtc
            };

            if (booking.StartTime >= booking.EndTime)
                return BadRequest("Время начала должно быть строго раньше времени окончания.");

            if (booking.StartTime < nowUtc - PastTimeGracePeriod)
                return BadRequest("Нельзя создать бронирование на прошедшее время.");

            // Валидация режима работы для помещений
            if (booking.RoomId.HasValue)
            {
                var studioStart = UtcToStudio(booking.StartTime.Value);
                var studioEnd = UtcToStudio(booking.EndTime.Value);

                if (!IsWithinStudioWorkingHours(studioStart, studioEnd))
                    return BadRequest(FormatWorkingHoursError(studioStart));
            }

            // Проверка конфликтов
            if (booking.StartTime.HasValue && booking.EndTime.HasValue
                && (booking.RoomId.HasValue || booking.InstrumentId.HasValue))
            {
                var conflicts = await HasConflictAsync(
                    bookingUidToIgnore: booking.BookingUid,
                    roomId: booking.RoomId,
                    instrumentId: booking.InstrumentId,
                    startTimeUtc: booking.StartTime.Value,
                    endTimeUtc: booking.EndTime.Value);

                if (conflicts)
                {
                    if (booking.RoomId.HasValue)
                        return Conflict("Помещение уже занято на выбранное время.");
                    return Conflict("Инструмент уже занят на выбранное время.");
                }
            }

            booking.Status = booking.EndTime >= nowUtc ? "in progress" : "completed";

            // Назначение сотрудника
            if (booking.StaffUid == null)
            {
                var randomStaff = await _context.StaffAdvanceds
                    .Select(s => new { s.StaffUid })
                    .FirstOrDefaultAsync();

                if (randomStaff != null)
                    booking.StaffUid = randomStaff.StaffUid;
            }

            // === ЛОГИКА АБОНЕМЕНТА ===
            var subscription = await _context.UserSubscriptionsAdvanceds
                .FirstOrDefaultAsync(s => s.UserUid == request.UserUid &&
                                        s.IsActive == true &&
                                        s.SessionsRemaining > 0 &&
                                        s.ValidUntil > nowUtc);

            decimal discountFactor = 1.0m;
            Guid? usedSubscriptionUid = null;

            if (subscription != null)
            {
                var plan = await _context.SubscriptionPlans.FindAsync(subscription.PlanId);
                if (plan != null)
                    discountFactor = 1 - (plan.DiscountPercentage / 100.0m);

                subscription.SessionsRemaining -= 1;
                if (subscription.SessionsRemaining <= 0) subscription.IsActive = false;
                usedSubscriptionUid = subscription.SubscriptionUid;
            }

            // === СЧЁТ ===
            var bill = new BillsAdvanced
            {
                BillUid = Guid.NewGuid(),
                BookingUid = booking.BookingUid,
                UserUid = booking.UserUid,
                TotalSum = 0,
                PaymentStatus = "not paid",
                CreationDate = nowUtc,
                SubscriptionUsed = subscription != null,
                SubscriptionUid = usedSubscriptionUid
            };

            _context.BookingsAdvanceds.Add(booking);
            _context.BillsAdvanceds.Add(bill);

            await _context.SaveChangesAsync();

            // === УВЕДОМЛЕНИЕ ===
            if (booking.UserUid.HasValue)
            {
                try
                {
                    var roomName = "";
                    var instrumentName = "";
                    if (booking.RoomId.HasValue)
                    {
                        var room = await _context.Rooms.FindAsync(booking.RoomId);
                        roomName = room?.Name ?? "Помещение";
                    }
                    else if (booking.InstrumentId.HasValue)
                    {
                        var instrument = await _context.Equipment.FindAsync(booking.InstrumentId);
                        instrumentName = instrument?.Name ?? "Инструмент";
                    }

                    var itemType = booking.RoomId.HasValue ? "помещения" : "инструмента";
                    var itemName = string.IsNullOrWhiteSpace(roomName) ? instrumentName : roomName;
                    var startStr = UtcToStudio(booking.StartTime.Value).ToString("dd.MM.yyyy HH:mm");
                    var endStr = UtcToStudio(booking.EndTime.Value).ToString("dd.MM.yyyy HH:mm");

                    var notification = new Notification
                    {
                        UserUid = booking.UserUid.Value,
                        BookingUid = booking.BookingUid,
                        NotificationType = "new_booking",
                        Title = "Бронирование подтверждено",
                        Message = $"Ваше бронирование {itemType} \"{itemName}\" на {startStr} – {endStr} успешно создано.",
                        CreatedAt = nowUtc,
                        IsRead = false
                    };

                    _context.Notifications.Add(notification);
                    await _context.SaveChangesAsync();
                }
                catch (Exception)
                {
                    // Бронь уже создана; ошибка уведомления не должна ломать ответ.
                }
            }

            // === ОБОРУДОВАНИЕ ===
            if (request.SelectedEquipment != null && request.SelectedEquipment.Any())
            {
                var uniqueIds = request.SelectedEquipment.Distinct().ToList();
                var equipmentLinks = uniqueIds.Select(eid => new BookingEquipment
                {
                    BookingUid = booking.BookingUid,
                    EquipmentId = eid,
                    Quantity = 1
                }).ToList();

                _context.BookingEquipments.AddRange(equipmentLinks);
                await _context.SaveChangesAsync();
            }

            // === РАСЧЁТ СТОИМОСТИ ===
            var billItems = new List<BillItemsAdvanced>();
            decimal totalSum = 0;

            if (booking.RoomId.HasValue)
            {
                var room = await _context.Rooms
                    .Include(r => r.RoomType)
                    .FirstOrDefaultAsync(r => r.RoomId == booking.RoomId);

                if (room != null)
                {
                    decimal price = room.RoomType?.RentalPricePerHour ?? 0m;
                    int hours = (int)Math.Ceiling((booking.EndTime.Value - booking.StartTime.Value).TotalHours);
                    if (hours < 1) hours = 1;

                    decimal itemTotal = (price * hours) * discountFactor;

                    billItems.Add(new BillItemsAdvanced
                    {
                        BillUid = bill.BillUid,
                        ItemType = "Room",
                        ItemName = discountFactor < 1.0m ? $"Аренда: {room.Name} (со скидкой)" : $"Аренда: {room.Name}",
                        Quantity = hours,
                        UnitPrice = price * discountFactor,
                        TotalPrice = itemTotal
                    });
                    totalSum += itemTotal;
                }
            }
            else if (booking.InstrumentId.HasValue)
            {
                var equipment = await _context.Equipment.FindAsync(booking.InstrumentId);
                if (equipment != null)
                {
                    decimal price = equipment.RentalPrice ?? 0m;
                    int days = (int)Math.Ceiling((booking.EndTime.Value - booking.StartTime.Value).TotalDays);
                    if (days < 1) days = 1;

                    decimal itemTotal = (price * days) * discountFactor;

                    billItems.Add(new BillItemsAdvanced
                    {
                        BillUid = bill.BillUid,
                        ItemType = "Instrument",
                        ItemName = discountFactor < 1.0m ? $"Аренда: {equipment.Name} (со скидкой)" : $"Аренда: {equipment.Name}",
                        Quantity = days,
                        UnitPrice = price * discountFactor,
                        TotalPrice = itemTotal
                    });
                    totalSum += itemTotal;
                }
            }

            var addedEquipment = await _context.BookingEquipments
                .Where(be => be.BookingUid == booking.BookingUid)
                .Include(be => be.Equipment)
                .ToListAsync();

            foreach (var link in addedEquipment)
            {
                if (link.Equipment == null) continue;
                decimal eqPrice = link.Equipment.RentalPrice ?? 0m;
                decimal discountedEqPrice = eqPrice * discountFactor;
                decimal itemTotal = discountedEqPrice;
                totalSum += itemTotal;

                billItems.Add(new BillItemsAdvanced
                {
                    BillUid = bill.BillUid,
                    ItemType = "Equipment",
                    ItemName = discountFactor < 1.0m
                        ? $"Доп. оборудование: {link.Equipment.Name} (со скидкой)"
                        : $"Доп. оборудование: {link.Equipment.Name}",
                    Quantity = 1,
                    UnitPrice = discountedEqPrice,
                    TotalPrice = itemTotal
                });
            }

            bill.TotalSum = totalSum;
            _context.BillItemsAdvanceds.AddRange(billItems);
            await _context.SaveChangesAsync();

            return CreatedAtAction("GetBookingsAdvanced", new { id = booking.BookingUid }, new
            {
                booking.BookingUid,
                booking.Status,
                BillUid = bill.BillUid,
                TotalSum = bill.TotalSum,
                SubscriptionUsed = bill.SubscriptionUsed
            });
        }

        // DELETE: api/BookingsAdvanced/5
        [HttpDelete("{id}")]
        public async Task<IActionResult> DeleteBookingsAdvanced(Guid id)
        {
            var bookingsAdvanced = await _context.BookingsAdvanceds.FindAsync(id);
            if (bookingsAdvanced == null)
                return NotFound();

            var bill = await _context.BillsAdvanceds
                .FirstOrDefaultAsync(b => b.BookingUid == bookingsAdvanced.BookingUid);

            if (bill != null && bill.SubscriptionUsed == true && bill.SubscriptionUid.HasValue)
            {
                var subscription = await _context.UserSubscriptionsAdvanceds
                    .FirstOrDefaultAsync(s => s.SubscriptionUid == bill.SubscriptionUid);

                if (subscription != null)
                {
                    subscription.SessionsRemaining = (subscription.SessionsRemaining ?? 0) + 1;
                    subscription.IsActive = true;
                }
            }

            _context.BookingsAdvanceds.Remove(bookingsAdvanced);
            await _context.SaveChangesAsync();

            return NoContent();
        }

        // DELETE: api/BookingsAdvanced/byUser/5
        [HttpDelete("byUser/{userUid}")]
        public async Task<IActionResult> DeleteBookingsByUser(Guid userUid)
        {
            var userBookings = await _context.BookingsAdvanceds
                .Where(b => b.UserUid == userUid)
                .ToListAsync();

            if (userBookings == null || !userBookings.Any())
                return NotFound("Бронирования для этого пользователя не найдены.");

            var bills = await _context.BillsAdvanceds
                .Where(b => userBookings.Any(booking => booking.BookingUid == b.BookingUid) &&
                            b.SubscriptionUsed == true &&
                            b.SubscriptionUid.HasValue)
                .ToListAsync();

            foreach (var bill in bills)
            {
                var subscription = await _context.UserSubscriptionsAdvanceds
                    .FirstOrDefaultAsync(s => s.SubscriptionUid == bill.SubscriptionUid);

                if (subscription != null)
                {
                    subscription.SessionsRemaining = (subscription.SessionsRemaining ?? 0) + 1;
                    subscription.IsActive = true;
                }
            }

            _context.BookingsAdvanceds.RemoveRange(userBookings);
            await _context.SaveChangesAsync();

            return NoContent();
        }

        private bool BookingsAdvancedExists(Guid id)
        {
            return _context.BookingsAdvanceds.Any(e => e.BookingUid == id);
        }

        // POST: api/BookingsAdvanced/admin/refresh-expired-statuses?staffUserUid={userUid}
        [HttpPost("admin/refresh-expired-statuses")]
        public async Task<ActionResult<object>> RefreshExpiredStatusesForAdmin([FromQuery] Guid staffUserUid)
        {
            var isStaff = await _context.StaffAdvanceds.AnyAsync(s => s.UserUid == staffUserUid);
            if (!isStaff)
                return Forbid();

            var updated = await RefreshBookingStatusesByEndTimeAsync();
            return Ok(new { updated });
        }
    }
}