const { BASE_URL } = require('../../config');

const WEEK = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function pad(n) { return n < 10 ? '0' + n : '' + n; }
function fmtDate(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

Page({
  data: {
    venueId: '',
    venue: null,
    // 日期
    date: '',
    dateChips: [],       // [{date, label, sub, selected}]
    maxDate: '',
    // 场地与时段
    courts: [],          // [{id, name}]
    selectedCourt: '',
    slotViews: [],       // [{index, label, state: free|booked|expired|selected}]
    // 表单
    name: '',
    phone: '',
    price: 0,
    canSubmit: false,
    // 状态
    loading: true,
    error: '',
    submitting: false,
  },

  onLoad(options) {
    const venueId = options.venue || '';
    const today = new Date();
    const max = new Date();
    max.setDate(max.getDate() + 29);
    this.setData({
      venueId,
      date: fmtDate(today),
      minDate: fmtDate(today),
      maxDate: fmtDate(max),
    });
    this.buildDateChips(today);
    this.loadVenue();
    this.loadAvailability();
  },

  buildDateChips(baseDate) {
    const chips = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(baseDate);
      d.setDate(d.getDate() + i);
      const ds = fmtDate(d);
      chips.push({
        date: ds,
        label: i === 0 ? '今天' : i === 1 ? '明天' : i === 2 ? '后天' : WEEK[d.getDay()],
        sub: pad(d.getMonth() + 1) + '-' + pad(d.getDate()),
        selected: ds === this.data.date,
      });
    }
    this.setData({ dateChips: chips });
  },

  loadVenue() {
    wx.request({
      url: BASE_URL + '/api/venues/' + encodeURIComponent(this.data.venueId),
      success: (res) => {
        if (res.statusCode === 200 && res.data && res.data.venue) {
          this.setData({ venue: res.data.venue, price: res.data.venue.pricePerSlot || 0 });
        }
      },
    });
  },

  loadAvailability() {
    const { venueId, date } = this.data;
    if (!venueId || !date) return;
    this.setData({ loading: true, error: '' });
    wx.request({
      url: BASE_URL + '/api/venues/' + encodeURIComponent(venueId) + '/availability?date=' + date,
      success: (res) => {
        if (res.statusCode === 200 && res.data && Array.isArray(res.data.slots)) {
          this._lastSlots = res.data.slots;
          const courts = (res.data.courts || []).map(c => ({ id: c.id, name: c.name, booked: c.booked || [] }));
          const selectedCourt = this.data.selectedCourt;
          const court = courts.find(c => c.id === selectedCourt) || courts[0] || null;
          this.setData({
            courts,
            selectedCourt: court ? court.id : '',
            loading: false,
          });
          this.renderSlots(res.data.slots, court);
        } else {
          this.setData({ loading: false, error: (res.data && res.data.error) || '时段加载失败' });
        }
      },
      fail: () => {
        this.setData({ loading: false, error: '网络异常，请检查网络后重试' });
      },
    });
  },

  renderSlots(slots, court) {
    const booked = court ? court.booked : [];
    const selected = this.data.selectedSlot;
    const slotViews = slots.map(s => {
      let state = 'free';
      if (s.expired) state = 'expired';
      else if (booked.indexOf(s.index) >= 0) state = 'booked';
      if (state === 'free' && selected != null && selected.index === s.index) state = 'selected';
      return { index: s.index, label: s.label, state };
    });
    this.setData({ slotViews });
  },

  pickDate(e) {
    const date = e.currentTarget.dataset.date;
    if (date === this.data.date) return;
    this.setData({ date, selectedSlot: null });
    this.buildDateChips(new Date(this.data.date + 'T00:00:00'));
    this.loadAvailability();
  },

  onDatePickerChange(e) {
    const date = e.detail.value;
    if (!date || date === this.data.date) return;
    this.setData({ date, selectedSlot: null });
    // chips 只展示未来 7 天；选择更早/更远日期时重建 chips（超出 7 天的日期不会高亮）
    const parts = date.split('-');
    this.buildDateChips(new Date(+parts[0], +parts[1] - 1, +parts[2]));
    this.loadAvailability();
  },

  pickCourt(e) {
    const id = e.currentTarget.dataset.id;
    if (id === this.data.selectedCourt) return;
    const court = this.data.courts.find(c => c.id === id);
    this.setData({ selectedCourt: id, selectedSlot: null });
    // 重新计算时段占用（courts 里带 booked）
    const slots = this._lastSlots || [];
    this.renderSlots(slots, court);
  },

  pickSlot(e) {
    const index = e.currentTarget.dataset.index;
    const view = this.data.slotViews.find(s => s.index === index);
    if (!view || view.state === 'booked' || view.state === 'expired') return;
    this.setData({
      selectedSlot: { index, label: view.label },
      slotViews: this.data.slotViews.map(s => Object.assign({}, s, {
        state: s.index === index ? 'selected' : (s.state === 'selected' ? 'free' : s.state),
      })),
    });
    this.updateCanSubmit();
  },

  onNameInput(e) {
    this.setData({ name: e.detail.value });
    this.updateCanSubmit();
  },

  onPhoneInput(e) {
    this.setData({ phone: e.detail.value });
    this.updateCanSubmit();
  },

  updateCanSubmit() {
    const { selectedSlot, name, phone, submitting } = this.data;
    const ok = !!selectedSlot && name.trim().length >= 1 && /^1\d{10}$/.test(phone) && !submitting;
    this.setData({ canSubmit: ok });
  },

  submit() {
    if (!this.data.canSubmit) return;
    const { venueId, date, selectedCourt, selectedSlot, name, phone } = this.data;
    this.setData({ submitting: true });
    this.updateCanSubmit();
    const that = this;
    wx.request({
      url: BASE_URL + '/api/bookings',
      method: 'POST',
      header: { 'Content-Type': 'application/json' },
      data: {
        venueId,
        courtId: selectedCourt,
        date,
        slotIndex: selectedSlot.index,
        name: name.trim(),
        phone: phone.trim(),
      },
      success: (res) => {
        if (res.statusCode === 200 && res.data && res.data.booking) {
          const b = res.data.booking;
          wx.showModal({
            title: '预约成功 🎉',
            content: b.courtName + '  ' + b.date + ' ' + b.label + '\n' + (res.data.note || '请提前 10 分钟到店，现场支付'),
            showCancel: false,
            confirmText: '知道了',
            success() {
              that.setData({ selectedSlot: null, submitting: false });
              that.updateCanSubmit();
              that.loadAvailability();
            },
          });
        } else if (res.statusCode === 409) {
          wx.showToast({ title: '该时段刚被预订，请换一个', icon: 'none' });
          that.setData({ submitting: false, selectedSlot: null });
          that.updateCanSubmit();
          that.loadAvailability();
        } else {
          wx.showToast({ title: (res.data && res.data.error) || '预约失败，请重试', icon: 'none' });
          that.setData({ submitting: false });
          that.updateCanSubmit();
        }
      },
      fail: () => {
        wx.showToast({ title: '网络异常，请重试', icon: 'none' });
        that.setData({ submitting: false });
        that.updateCanSubmit();
      },
    });
  },
});
