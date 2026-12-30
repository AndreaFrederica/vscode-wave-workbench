// SPDX-License-Identifier: MPL-2.0

interface channel_if;
  logic [3:0] data = 0;
  logic [3:0] mask = 0;
  modport source(output data, mask);
  modport sink(input data, mask);
endinterface

module virtual_if_expr_tb;
  channel_if left();
  channel_if right();
  virtual channel_if.source wr;
  virtual channel_if.sink a, b;
  logic [3:0] result = 0;
  logic sel = 1;
  int calls;

  function automatic logic choose();
    calls++;
    return sel;
  endfunction

  initial begin
    $dumpfile("trace.vcd");
    $dumpvars(0, virtual_if_expr_tb);
    wr = left;
    a = left;
    b = right;
    #1 wr.data = 4'h3;
    wr.mask = 4'hf;
    wr = right;
    #1 wr.data = 4'h9;
    #1 result = (a.data ^ b.data) & a.mask;
    if (result !== 4'ha) $fatal(1, "masked XOR");
    #1 result = {a.data[3:2], b.data[1:0]};
    if (result !== 4'h1) $fatal(1, "part selects");
    #1 result = sel ? a.data : b.data;
    if (result !== 4'h3) $fatal(1, "true branch");
    #1 wr.data[1:0] = a.data[3:2];
    if (right.data !== 4'h8) $fatal(1, "partial write");
    #1 {wr.mask, wr.data} = {a.data, a.mask};
    if ({right.mask, right.data} !== 8'h3f) $fatal(1, "concatenated write");
    #1 a = right;
    #1 result = ~a.data;
    if (result !== 0) $fatal(1, "rebinding");
    #1 sel = 0;
    result = sel ? a.data : b.mask;
    if (result !== 4'h3) $fatal(1, "false branch");
    #1 result = sel && a.data;
    if (result !== 0) $fatal(1, "short circuit");
    #1 result = choose() ? a.mask : b.data;
    if (calls != 1 || result !== 4'hf) $fatal(1, "conditional side effect");
    #1 result = a.data & b.data;
    #1 $finish;
  end
endmodule
