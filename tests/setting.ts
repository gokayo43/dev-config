/** Sets one variable of this process's environment, which every child it starts inherits, until disposed. */
export function setting(name: string, value: string): Disposable {
  const previous = process.env[name];
  process.env[name] = value;
  return {
    [Symbol.dispose]: () => {
      if (previous === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = previous;
    },
  };
}
